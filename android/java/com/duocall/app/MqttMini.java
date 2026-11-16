package com.duocall.app;

import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Random;

/**
 * Tiny MQTT 3.1.1 client (QoS 0, clean session) used only for presence.
 *
 * Why MQTT and not ntfy heartbeats: ntfy.sh free accounts are limited to 250
 * messages/day. Announcing presence every few seconds would burn that quota in
 * minutes, after which one phone silently stops publishing and the other phone
 * shows it as offline. MQTT gives us liveness without application messages:
 *
 *   - keepalive PINGREQ/PINGRESP keeps the TCP session alive,
 *   - a retained "online" message is stored by the broker,
 *   - a Last-Will "offline" message is published by the broker as soon as the
 *     TCP session dies (network loss, process killed, etc.).
 *
 * No third-party libraries are available in this Gradle-less build, so the few
 * packets needed are encoded by hand.
 */
final class MqttMini {

    interface Listener {
        /** Called on the connection thread after CONNACK success. */
        void onConnected();

        /** A PUBLISH arrived (payload is UTF-8 JSON for presence). */
        void onMessage(String topic, String payload, boolean retained);

        /** Connection dropped; a reconnect will be attempted automatically. */
        void onDisconnected(String reason);
    }

    private static final int CONNECT_TIMEOUT_MS = 10000;
    private static final int PING_INTERVAL_MS = 10000;
    private static final int KEEPALIVE_SEC = 30;
    /** If nothing arrives for this long, drop and reconnect. */
    private static final long DEAD_AFTER_MS = 45000L;

    private final String[] hosts;
    private final int port;
    private final String clientId;
    private final String willTopic;
    private final String willPayload;
    private final Listener listener;

    private volatile boolean running;
    private volatile boolean connected;
    private volatile Socket socket;
    private volatile OutputStream out;
    private volatile long lastInboundAt;
    private volatile String lastReason = "";
    private volatile long connectedAt = 0L;
    private volatile int attempt = 0;
    private volatile String brokerHost = "";

    private Thread thread;
    private int packetId = 1;

    MqttMini(String[] hosts, int port, String clientId,
             String willTopic, String willPayload, Listener listener) {
        this.hosts = hosts;
        this.port = port;
        this.clientId = clientId;
        this.willTopic = willTopic;
        this.willPayload = willPayload;
        this.listener = listener;
    }

    void start() {
        synchronized (this) {
            if (running) return;
            running = true;
            thread = new Thread(this::run, "duocall-mqtt");
            thread.setDaemon(true);
            thread.start();
        }
    }

    /**
     * Stop for good. The socket is closed WITHOUT an MQTT DISCONNECT packet on
     * purpose: that makes the broker publish our Last-Will "offline" message.
     */
    void stop() {
        running = false;
        Socket s = socket;
        if (s != null) closeQuietly(s);
        Thread t = thread;
        if (t != null) t.interrupt();
        thread = null;
        connected = false;
    }

    boolean isConnected() {
        return connected;
    }

    String brokerHost() {
        return brokerHost;
    }

    String lastReason() {
        return lastReason;
    }

    long connectedSince() {
        return connectedAt;
    }

    /** Publish a QoS-0 message. Ignored while disconnected. */
    boolean publish(String topic, String payload, boolean retain) {
        if (!connected) return false;
        try {
            ByteArrayOutputStream body = new ByteArrayOutputStream();
            writeString(body, topic);
            byte[] bytes = payload.getBytes(StandardCharsets.UTF_8);
            body.write(bytes, 0, bytes.length);
            ByteArrayOutputStream pkt = new ByteArrayOutputStream();
            pkt.write(retain ? 0x31 : 0x30);
            writeVarint(pkt, body.size());
            pkt.write(body.toByteArray(), 0, body.size());
            sendPacket(pkt.toByteArray());
            return true;
        } catch (Throwable t) {
            lastReason = "publish " + t.getMessage();
            return false;
        }
    }

    /** Subscribe with QoS 0. */
    boolean subscribe(String filter) {
        if (!connected) return false;
        try {
            ByteArrayOutputStream body = new ByteArrayOutputStream();
            int pid;
            synchronized (this) {
                pid = packetId++;
                if (packetId > 65000) packetId = 1;
            }
            body.write((pid >> 8) & 0xFF);
            body.write(pid & 0xFF);
            writeString(body, filter);
            body.write(0);
            ByteArrayOutputStream pkt = new ByteArrayOutputStream();
            pkt.write(0x82);
            writeVarint(pkt, body.size());
            pkt.write(body.toByteArray(), 0, body.size());
            sendPacket(pkt.toByteArray());
            return true;
        } catch (Throwable t) {
            lastReason = "subscribe " + t.getMessage();
            return false;
        }
    }

    private void run() {
        long backoff = 1000L;
        while (running) {
            Socket s = null;
            int idx = Math.abs(attempt++) % hosts.length;
            brokerHost = hosts[idx];
            try {
                s = new Socket();
                socket = s;
                s.connect(new InetSocketAddress(brokerHost, port), CONNECT_TIMEOUT_MS);
                s.setTcpNoDelay(true);
                s.setKeepAlive(true);
                s.setSoTimeout(0);
                OutputStream o = s.getOutputStream();
                out = o;
                connected = false;
                lastInboundAt = System.currentTimeMillis();
                sendPacket(buildConnect());

                Thread pinger = startPinger();
                try {
                    readLoop(s.getInputStream());
                } finally {
                    if (pinger != null) pinger.interrupt();
                }
            } catch (Throwable t) {
                lastReason = t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage();
            } finally {
                boolean wasConnected = connected;
                connected = false;
                closeQuietly(s);
                socket = null;
                out = null;
                if (running) {
                    try {
                        listener.onDisconnected(lastReason);
                    } catch (Throwable ignored) {
                    }
                    sleep(wasConnected ? 1000L : backoff);
                    backoff = Math.min(backoff * 2L, 30000L);
                }
            }
        }
    }

    private Thread startPinger() {
        Thread t = new Thread(() -> {
            while (running) {
                sleep(PING_INTERVAL_MS);
                if (!running) return;
                long now = System.currentTimeMillis();
                if (now - lastInboundAt > DEAD_AFTER_MS) {
                    lastReason = "keepalive timeout";
                    Socket s = socket;
                    if (s != null) closeQuietly(s);
                    return;
                }
                if (connected) {
                    try {
                        sendPacket(new byte[] {(byte) 0xC0, 0x00});
                    } catch (Throwable e) {
                        Socket s = socket;
                        if (s != null) closeQuietly(s);
                        return;
                    }
                }
            }
        }, "duocall-mqtt-ping");
        t.setDaemon(true);
        t.start();
        return t;
    }

    private void readLoop(InputStream in) throws IOException {
        while (running) {
            int header = in.read();
            if (header < 0) {
                throw new EOFException("broker closed");
            }
            int remLen = readVarint(in);
            byte[] body = new byte[remLen];
            int off = 0;
            while (off < remLen) {
                int n = in.read(body, off, remLen - off);
                if (n < 0) throw new EOFException("truncated packet");
                off += n;
            }
            lastInboundAt = System.currentTimeMillis();
            int type = (header >> 4) & 0x0F;

            if (type == 2) { // CONNACK
                int rc = body.length > 1 ? (body[1] & 0xFF) : 255;
                if (rc != 0) {
                    throw new IOException("CONNACK rc=" + rc);
                }
                connected = true;
                connectedAt = System.currentTimeMillis();
                lastReason = "";
                try {
                    listener.onConnected();
                } catch (Throwable ignored) {
                }
            } else if (type == 3) { // PUBLISH
                int qos = (header >> 1) & 0x03;
                boolean retain = (header & 0x01) != 0;
                int pos = 0;
                if (body.length < 2) continue;
                int tlen = ((body[0] & 0xFF) << 8) | (body[1] & 0xFF);
                pos = 2;
                if (pos + tlen > body.length) continue;
                String topic = new String(body, pos, tlen, StandardCharsets.UTF_8);
                pos += tlen;
                if (qos > 0) pos += 2; // packet id
                if (pos > body.length) continue;
                String payload = new String(body, pos, body.length - pos, StandardCharsets.UTF_8);
                try {
                    listener.onMessage(topic, payload, retain);
                } catch (Throwable ignored) {
                }
            }
            // SUBACK (9), PINGRESP (13) and anything else are ignored.
        }
    }

    private byte[] buildConnect() {
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        writeString(body, "MQTT");
        body.write(4); // protocol level 3.1.1
        int flags = 0x02; // clean session
        if (willTopic != null) {
            flags |= 0x04; // will flag
            flags |= 0x20; // will retain
        }
        body.write(flags);
        body.write((KEEPALIVE_SEC >> 8) & 0xFF);
        body.write(KEEPALIVE_SEC & 0xFF);
        writeString(body, clientId);
        if (willTopic != null) {
            writeString(body, willTopic);
            writeString(body, willPayload == null ? "" : willPayload);
        }
        ByteArrayOutputStream pkt = new ByteArrayOutputStream();
        pkt.write(0x10);
        writeVarint(pkt, body.size());
        pkt.write(body.toByteArray(), 0, body.size());
        return pkt.toByteArray();
    }

    private void sendPacket(byte[] pkt) throws IOException {
        OutputStream o = out;
        if (o == null) throw new IOException("not connected");
        synchronized (this) {
            o.write(pkt);
            o.flush();
        }
    }

    private static void writeString(ByteArrayOutputStream out, String s) {
        byte[] b = (s == null ? "" : s).getBytes(StandardCharsets.UTF_8);
        out.write((b.length >> 8) & 0xFF);
        out.write(b.length & 0xFF);
        out.write(b, 0, b.length);
    }

    private static void writeVarint(ByteArrayOutputStream out, int value) {
        int n = value;
        do {
            int b = n % 128;
            n /= 128;
            if (n > 0) b |= 0x80;
            out.write(b);
        } while (n > 0);
    }

    private static int readVarint(InputStream in) throws IOException {
        int multiplier = 1;
        int value = 0;
        int b;
        do {
            b = in.read();
            if (b < 0) throw new EOFException("bad varint");
            value += (b & 0x7F) * multiplier;
            multiplier *= 128;
            if (multiplier > 128 * 128 * 128) throw new IOException("varint too long");
        } while ((b & 0x80) != 0);
        return value;
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
        }
    }

    private static void closeQuietly(Socket s) {
        if (s == null) return;
        try {
            s.close();
        } catch (Throwable ignored) {
        }
    }

    /** Short random suffix so two devices never share a client id. */
    static String randomSuffix() {
        return Long.toString(new Random().nextLong() & 0xFFFFFFL, 36);
    }
}
