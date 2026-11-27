package com.duocall.app;

import android.util.Log;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * YouTube cipher/signature decryption (Rave's MeriyahEngine equivalent).
 * Decrypts YouTube's signature cipher ("n" parameter) so we can get real
 * streaming URLs that work without the official IFrame player.
 */
public class YouTubeCipher {

    private static final String TAG = "YouTubeCipher";

    private String jsUrl;
    private String cipherFunctionName;
    private List<String> cipherFunctions;

    public YouTubeCipher() {
        this.cipherFunctions = new ArrayList<>();
    }

    public void setJsUrl(String jsUrl) {
        this.jsUrl = jsUrl;
    }

    public void setCipherFunctionName(String name) {
        this.cipherFunctionName = name;
    }

    /**
     * Decrypt YouTube signature cipher.
     * @param signature The encrypted signature from YouTube's stream map
     * @return Decrypted signature
     */
    public String decrypt(String signature) {
        if (signature == null || signature.isEmpty() || cipherFunctions.isEmpty()) {
            return signature;
        }
        String sig = signature;
        for (String func : cipherFunctions) {
            sig = applyFunction(sig, func);
        }
        return sig;
    }

    private String applyFunction(String sig, String func) {
        if (func.startsWith("reverse")) {
            return reverse(sig);
        } else if (func.startsWith("slice")) {
            int pos = extractNumber(func);
            return slice(sig, pos);
        } else if (func.startsWith("swap")) {
            int pos = extractNumber(func);
            return swap(sig, pos);
        }
        return sig;
    }

    private String reverse(String sig) {
        return new StringBuilder(sig).reverse().toString();
    }

    private String slice(String sig, int pos) {
        if (pos >= sig.length()) return sig;
        return sig.substring(pos);
    }

    private String swap(String sig, int pos) {
        if (pos >= sig.length() || pos < 0) return sig;
        char first = sig.charAt(0);
        char[] chars = sig.toCharArray();
        chars[0] = chars[pos];
        chars[pos] = first;
        return new String(chars);
    }

    private int extractNumber(String func) {
        Matcher m = Pattern.compile("\\d+").matcher(func);
        if (m.find()) {
            return Integer.parseInt(m.group());
        }
        return 0;
    }

    /**
     * Extract cipher functions from YouTube player JS.
     * Looks for the function that decrypts signatures.
     */
    public List<String> extractCipherFunctions(String jsCode, String functionName) {
        List<String> functions = new ArrayList<>();
        if (jsCode == null || functionName == null) return functions;

        // Find the function definition
        String patternStr = "function " + functionName + "\\(a\\)\\{([^}]+)\\}";
        Pattern pattern = Pattern.compile(patternStr);
        Matcher matcher = pattern.matcher(jsCode);
        if (matcher.find()) {
            String body = matcher.group(1);
            // Split by semicolons to get individual operations
            String[] ops = body.split(";");
            for (String op : ops) {
                op = op.trim();
                if (!op.isEmpty()) {
                    functions.add(op);
                }
            }
        }
        return functions;
    }

    /**
     * Extract the cipher function name from YouTube player JS.
     * Looks for patterns like: "a=function(a){...}" or "var X=function(a){...}"
     */
    public String extractCipherFunctionName(String jsCode) {
        if (jsCode == null) return null;
        // Look for patterns like: "signature=function(a){...}" or "var X=function(a){...a.split..."
        Pattern p = Pattern.compile("(?:\\w+|\\.)*\\.?(\\w+)\\s*=\\s*function\\(a\\).*?a\\.split");
        Matcher m = p.matcher(jsCode);
        if (m.find()) {
            return m.group(1);
        }
        return null;
    }
}
