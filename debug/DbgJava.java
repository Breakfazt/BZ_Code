// BZ Code's Java/Kotlin debugger helper. It starts your program under Java's own debugging interface (JDI)
// and talks to BZ Code over a local connection (127.0.0.1 only).
// Usage: java DbgJava.java PORT ROOT CLASSPATH MAINCLASS
import com.sun.jdi.*;
import com.sun.jdi.connect.*;
import com.sun.jdi.event.*;
import com.sun.jdi.request.*;
import java.io.*;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.stream.*;

public class DbgJava {
    static Socket sock;
    static OutputStream sockOut;
    static VirtualMachine vm;
    static Path root;
    static final BlockingQueue<String> cmds = new LinkedBlockingQueue<>();
    static final Map<String, Set<Integer>> wanted = new ConcurrentHashMap<>();
    static final Map<String, List<BreakpointRequest>> placed = new ConcurrentHashMap<>();
    static final Map<String, String> resolved = new ConcurrentHashMap<>();
    static List<Path> allFiles = null;

    static synchronized void send(String json) {
        try {
            sockOut.write((json + "\n").getBytes(StandardCharsets.UTF_8));
            sockOut.flush();
        } catch (IOException e) {
            Runtime.getRuntime().halt(1);
        }
    }

    static String esc(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (char c : s.toCharArray()) {
            switch (c) {
                case '"': b.append("\\\""); break;
                case '\\': b.append("\\\\"); break;
                case '\n': b.append("\\n"); break;
                case '\r': break;
                case '\t': b.append("\\t"); break;
                default: if (c < 32) b.append(' '); else b.append(c);
            }
        }
        return b.append('"').toString();
    }

    public static void main(String[] a) throws Exception {
        int port = Integer.parseInt(a[0]);
        root = Paths.get(a[1]).toAbsolutePath().normalize();
        String classpath = a[2], mainClass = a[3];
        sock = new Socket("127.0.0.1", port);
        sockOut = sock.getOutputStream();
        send("{\"event\":\"ready\"}");

        Thread reader = new Thread(() -> {
            try (BufferedReader r = new BufferedReader(new InputStreamReader(sock.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = r.readLine()) != null) {
                    if (line.contains("\"cmd\":\"breakpoints\"")) {
                        String file = str(line, "file");
                        List<Integer> lines = new ArrayList<>();
                        java.util.regex.Matcher m = java.util.regex.Pattern.compile("\"lines\":\\[([^\\]]*)\\]").matcher(line);
                        if (m.find()) for (String s : m.group(1).split(",")) if (!s.isBlank()) lines.add(Integer.parseInt(s.trim()));
                        setBreakpoints(file, lines);
                    } else {
                        String c = str(line, "cmd");
                        if (c != null) cmds.add(c);
                    }
                }
            } catch (IOException e) { /* closed */ }
            Runtime.getRuntime().halt(1); // BZ Code went away
        });
        reader.setDaemon(true);
        reader.start();

        String go = cmds.take(); // "go" (breakpoints arrive first)
        LaunchingConnector lc = Bootstrap.virtualMachineManager().defaultConnector();
        Map<String, Connector.Argument> args = lc.defaultArguments();
        args.get("main").setValue(mainClass);
        args.get("options").setValue("-cp \"" + classpath + "\"");
        vm = lc.launch(args);

        Process proc = vm.process();
        Thread pOut = pump(proc.getInputStream(), System.out);
        Thread pErr = pump(proc.getErrorStream(), System.err);
        Thread in = new Thread(() -> {
            try {
                OutputStream to = proc.getOutputStream();
                byte[] buf = new byte[4096];
                int n;
                while ((n = System.in.read(buf)) > 0) { to.write(buf, 0, n); to.flush(); }
            } catch (IOException e) { /* program ended */ }
        });
        in.setDaemon(true);
        in.start();

        EventRequestManager erm = vm.eventRequestManager();
        ClassPrepareRequest cpr = erm.createClassPrepareRequest();
        cpr.setSuspendPolicy(EventRequest.SUSPEND_ALL);
        cpr.enable();
        for (ReferenceType t : vm.allClasses()) applyTo(t);

        int exit = 0;
        vm.resume();
        EventQueue q = vm.eventQueue();
        boolean done = false;
        while (!done) {
            EventSet set;
            try { set = q.remove(); } catch (VMDisconnectedException e) { break; }
            boolean resume = true;
            for (Event ev : set) {
                if (ev instanceof ClassPrepareEvent) {
                    applyTo(((ClassPrepareEvent) ev).referenceType());
                } else if (ev instanceof BreakpointEvent || ev instanceof StepEvent) {
                    ThreadReference th = ((LocatableEvent) ev).thread();
                    for (StepRequest sr : erm.stepRequests()) { if (sr.thread().equals(th)) { erm.deleteEventRequest(sr); break; } }
                    boolean shown = report(th, ev instanceof BreakpointEvent ? "breakpoint" : "step");
                    if (!shown) { addStep(erm, th, StepRequest.STEP_OVER); continue; }
                    String c = cmds.take();
                    send("{\"event\":\"running\"}");
                    if (c.equals("next")) addStep(erm, th, StepRequest.STEP_OVER);
                    else if (c.equals("stepIn")) addStep(erm, th, StepRequest.STEP_INTO);
                    else if (c.equals("stepOut")) addStep(erm, th, StepRequest.STEP_OUT);
                    else if (c.equals("stop")) { vm.exit(0); }
                } else if (ev instanceof VMDeathEvent || ev instanceof VMDisconnectEvent) {
                    done = true;
                    resume = false;
                }
            }
            if (resume) { try { set.resume(); } catch (VMDisconnectedException e) { done = true; } }
        }
        try { pOut.join(2000); pErr.join(2000); } catch (InterruptedException e) { /* ignore */ }
        try { exit = proc.waitFor(); } catch (Exception e) { exit = 0; }
        send("{\"event\":\"terminated\",\"code\":" + exit + "}");
        System.out.flush();
        System.err.flush();
        Runtime.getRuntime().halt(exit);
    }

    static Thread pump(InputStream from, PrintStream to) {
        Thread t = new Thread(() -> {
            try {
                byte[] buf = new byte[4096];
                int n;
                while ((n = from.read(buf)) > 0) { to.write(buf, 0, n); to.flush(); }
            } catch (IOException e) { /* ended */ }
        });
        t.start();
        return t;
    }

    static String str(String json, String key) {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("\"" + key + "\":\"((?:[^\"\\\\]|\\\\.)*)\"").matcher(json);
        if (!m.find()) return null;
        return m.group(1).replace("\\\\", "\u0000").replace("\\\"", "\"").replace("\\/", "/").replace("\u0000", "\\");
    }

    static void addStep(EventRequestManager erm, ThreadReference th, int depth) {
        StepRequest sr = erm.createStepRequest(th, StepRequest.STEP_LINE, depth);
        for (String ex : new String[] {"java.*", "javax.*", "jdk.*", "sun.*", "com.sun.*", "kotlin.*", "kotlinx.*"}) sr.addClassExclusionFilter(ex);
        sr.addCountFilter(1);
        sr.setSuspendPolicy(EventRequest.SUSPEND_ALL);
        sr.enable();
    }

    // ----- breakpoints -----
    static void setBreakpoints(String file, List<Integer> lines) {
        if (vm != null) {
            for (BreakpointRequest r : placed.getOrDefault(file, List.of())) {
                try { vm.eventRequestManager().deleteEventRequest(r); } catch (Exception e) { /* gone */ }
            }
        }
        placed.put(file, new CopyOnWriteArrayList<>());
        wanted.put(file, new LinkedHashSet<>(lines));
        if (vm != null) for (ReferenceType t : vm.allClasses()) applyTo(t, file);
    }

    static void applyTo(ReferenceType t) {
        for (String f : wanted.keySet()) applyTo(t, f);
    }

    static void applyTo(ReferenceType t, String file) {
        String src;
        try { src = t.sourceName(); } catch (AbsentInformationException e) { return; }
        if (!src.equals(Paths.get(file).getFileName().toString())) return;
        for (int n : wanted.getOrDefault(file, Set.of())) {
            try {
                List<Location> locs = t.locationsOfLine(n);
                if (locs.isEmpty()) continue;
                BreakpointRequest r = vm.eventRequestManager().createBreakpointRequest(locs.get(0));
                r.setSuspendPolicy(EventRequest.SUSPEND_ALL);
                r.enable();
                placed.computeIfAbsent(file, k -> new CopyOnWriteArrayList<>()).add(r);
            } catch (AbsentInformationException | ClassNotPreparedException e) { /* not yet */ }
        }
    }

    // ----- stopping -----
    static String resolve(Location loc) {
        try {
            String sp = loc.sourcePath().replace('\\', '/');
            String hit = resolved.get(sp);
            if (hit != null) return hit.isEmpty() ? null : hit;
            if (allFiles == null) {
                try (Stream<Path> s = Files.walk(root, 8)) {
                    allFiles = s.filter(Files::isRegularFile).limit(20000).collect(Collectors.toList());
                }
            }
            String found = "";
            for (Path p : allFiles) {
                String ps = p.toString().replace('\\', '/');
                if (ps.endsWith("/" + sp) || ps.equals(sp)) { found = p.toString(); break; }
            }
            resolved.put(sp, found);
            return found.isEmpty() ? null : found;
        } catch (Exception e) {
            return null;
        }
    }

    static boolean report(ThreadReference th, String reason) {
        try {
            StringBuilder frames = new StringBuilder(), vars = new StringBuilder();
            int id = 0;
            List<StackFrame> all = th.frames();
            for (int i = 0; i < all.size() && id < 20; i++) {
                StackFrame f = all.get(i);
                String file = resolve(f.location());
                if (file == null) continue;
                String cls = f.location().declaringType().name();
                cls = cls.substring(cls.lastIndexOf('.') + 1);
                if (id > 0) { frames.append(','); vars.append(','); }
                frames.append("{\"id\":").append(id).append(",\"name\":").append(esc(cls + "." + f.location().method().name()))
                      .append(",\"file\":").append(esc(file)).append(",\"line\":").append(f.location().lineNumber()).append('}');
                vars.append('"').append(id).append("\":[").append(describe(f, th)).append(']');
                id++;
            }
            if (id == 0) return false;
            send("{\"event\":\"stopped\",\"reason\":\"" + reason + "\",\"frames\":[" + frames + "],\"variables\":{" + vars + "}}");
            return true;
        } catch (IncompatibleThreadStateException e) {
            return false;
        }
    }

    static String describe(StackFrame f, ThreadReference th) {
        StringBuilder b = new StringBuilder();
        try {
            List<LocalVariable> list = f.visibleVariables();
            Map<LocalVariable, Value> vals = f.getValues(list);
            int n = 0;
            for (LocalVariable lv : list) {
                if (n++ >= 60) break;
                if (b.length() > 0) b.append(',');
                b.append("{\"name\":").append(esc(lv.name())).append(",\"value\":").append(esc(show(vals.get(lv), th)))
                 .append(",\"type\":").append(esc(lv.typeName().substring(lv.typeName().lastIndexOf('.') + 1))).append('}');
            }
        } catch (AbsentInformationException e) {
            /* built without -g: no local variable names */
        }
        return b.toString();
    }

    static String clip(String s) {
        s = s.replace('\n', ' ').replace('\r', ' ');
        return s.length() > 160 ? s.substring(0, 157) + "..." : s;
    }

    static String show(Value v, ThreadReference th) {
        try {
            if (v == null) return "null";
            if (v instanceof StringReference) return clip("\"" + ((StringReference) v).value() + "\"");
            if (v instanceof PrimitiveValue) return v.toString();
            if (v instanceof ArrayReference) {
                ArrayReference ar = (ArrayReference) v;
                StringBuilder b = new StringBuilder("[");
                int len = ar.length();
                for (int i = 0; i < Math.min(len, 8); i++) { if (i > 0) b.append(", "); b.append(show(ar.getValue(i), th)); }
                if (len > 8) b.append(", …");
                return clip(((ArrayType) ar.type()).componentTypeName() + "[" + len + "] " + b + "]");
            }
            if (v instanceof ObjectReference) {
                ObjectReference o = (ObjectReference) v;
                Method ts = o.referenceType().methodsByName("toString", "()Ljava/lang/String;").stream().findFirst().orElse(null);
                if (ts != null) {
                    Value r = o.invokeMethod(th, ts, List.of(), ObjectReference.INVOKE_SINGLE_THREADED);
                    if (r instanceof StringReference) return clip(((StringReference) r).value());
                }
                return o.referenceType().name();
            }
            return String.valueOf(v);
        } catch (Exception e) {
            return "<unavailable>";
        }
    }
}
