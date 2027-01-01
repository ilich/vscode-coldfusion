import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import javax.script.ScriptEngine;
import javax.script.ScriptEngineFactory;

/**
 * Prints Lucee's parse tree (astFromString, serialised with serializeJSON) for each file given.
 *
 * Usage: AstDump (auto|tag|script) file...
 * Output (stdout): one JSON object per line, {"file": ..., "ast": ...} or {"file": ..., "error": ...}.
 * Lucee's own stdout and stderr output is sent to stderr. Run by scripts/lucee-ast.mts.
 *
 * Each file gets a new script engine, so nothing one file declares (such as an import) can change how the next
 * one is parsed. scripts/lucee-ast.mts checks that by recording the goldens twice, in opposite orders.
 */
public class AstDump {
    public static void main(String[] args) throws Exception {
        PrintStream out = new PrintStream(System.out, true, "UTF-8");
        System.setOut(System.err);

        String requested = args[0];
        ScriptEngineFactory factory = (ScriptEngineFactory) Class.forName("lucee.runtime.script.CFMLScriptEngineFactory")
                .getDeclaredConstructor().newInstance();

        for (int i = 1; i < args.length; i++) {
            String file = args[i];
            try {
                ScriptEngine engine = factory.getScriptEngine();
                String src = new String(Files.readAllBytes(Paths.get(file)), StandardCharsets.UTF_8);
                String mode = requested.equals("auto") ? detectMode(file, src) : requested;
                engine.put("src", src);
                engine.put("mode", mode);
                Object json = engine.eval("serializeJSON(astFromString(src, mode))");
                out.println("{\"file\":" + quote(file) + ",\"ast\":" + json + "}");
            } catch (Throwable t) {
                Throwable root = t;
                while (root.getCause() != null && root.getCause() != root) {
                    root = root.getCause();
                }
                String message = root.getMessage() != null ? root.getMessage() : root.toString();
                out.println("{\"file\":" + quote(file) + ",\"error\":" + quote(message) + "}");
            }
        }
        out.flush();
        System.exit(0);
    }

    /**
     * .cfs is script. A .cfc is script when it has no "<cf" or "</cf" anywhere, or when it starts (after whitespace
     * and comments) with component, interface, abstract, final or import, as Lucee reads a file (01-tags.md §4.16).
     */
    static String detectMode(String file, String src) {
        String name = Path.of(file).getFileName().toString().toLowerCase();
        if (name.endsWith(".cfs")) {
            return "script";
        }
        if (!name.endsWith(".cfc")) {
            return "tag";
        }
        String lower = src.toLowerCase();
        if (!lower.contains("<cf") && !lower.contains("</cf")) {
            return "script";
        }
        int i = 0;
        int n = src.length();
        while (i < n) {
            char c = src.charAt(i);
            if (Character.isWhitespace(c) || c == '\uFEFF') {
                i++;
            } else if (src.startsWith("/*", i)) {
                int end = src.indexOf("*/", i + 2);
                i = end < 0 ? n : end + 2;
            } else if (src.startsWith("//", i)) {
                int end = src.indexOf('\n', i);
                i = end < 0 ? n : end + 1;
            } else {
                break;
            }
        }
        String rest = src.substring(i).toLowerCase();
        for (String word : new String[] {"component", "interface", "abstract", "final", "import"}) {
            if (rest.startsWith(word) && (rest.length() == word.length() || !Character.isLetterOrDigit(rest.charAt(word.length())) && rest.charAt(word.length()) != '_')) {
                return "script";
            }
        }
        return "tag";
    }

    static String quote(String s) {
        StringBuilder sb = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
            }
        }
        return sb.append('"').toString();
    }
}
