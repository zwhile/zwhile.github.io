#!/usr/bin/env python3
"""Runs an assignment's checks in the terminal and makes a certificate.

    curl -fsSL https://zwhile.prof/autograder/submit.py -o submit.py
    python3 submit.py CODE file.cpp

Needs only Python 3.6 or newer, openssl, and g++ for C++ assignments."""
import argparse, base64, builtins, datetime, getpass, gzip, hashlib, hmac, json, os, re, shutil, struct, subprocess, sys, tempfile, textwrap, urllib.error, urllib.request, uuid, zlib

SITE = os.environ.get("AUTOGRADER_SITE", "https://zwhile.prof/autograder")


def stop(message):
    sys.exit("\n" + message)


def fetch(url, data=None):
    headers = {"User-Agent": "autograder-submit/1.0"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=headers), timeout=20) as r:
        return r.read()


def ask(question, default=""):
    """Asks on the terminal itself, so this also works when the script is piped in."""
    try:
        with open("/dev/tty", "r+b", buffering=0) as t:
            t.write((question + (" [%s]" % default if default else "") + ": ").encode())
            line = b""
            while not line.endswith(b"\n"):
                more = t.read(1)
                if not more:
                    break
                line += more
            return line.decode("utf-8", "replace").strip() or default
    except OSError:
        stop("Add --name and --user to the command, since there is no terminal to type in.")


def open_assignment(code):
    clean = re.sub(r"[^A-Z0-9]", "", code.upper())[:40]
    master = hashlib.pbkdf2_hmac("sha256", clean.encode(), b"autograder assignment v1", 600000)
    part = lambda label: hmac.new(master, label, hashlib.sha256).digest()
    try:
        data = fetch("%s/assignments/%s.bin" % (SITE, part(b"name").hex()[:24]))
    except urllib.error.HTTPError as e:
        stop("That code does not match an assignment. Check it against the worksheet or Blackboard." if e.code == 404 else "The assignment could not be downloaded (error %d)." % e.code)
    except OSError:
        stop("The assignment could not be downloaded. Check your internet connection.")
    front, tag = data[:-32], data[-32:]
    if not hmac.compare_digest(hmac.new(part(b"check"), front, hashlib.sha256).digest(), tag):
        stop("The assignment did not download correctly. Try again.")
    if not shutil.which("openssl"):
        stop("This needs the openssl program, which is not installed here. Use the web page instead.")
    plain = subprocess.run(["openssl", "enc", "-d", "-aes-256-ctr", "-K", part(b"lock").hex(), "-iv", front[:16].hex()], input=front[16:], stdout=subprocess.PIPE, check=True).stdout
    return json.loads(gzip.decompress(plain).decode()), "-".join(clean[i:i + 4] for i in range(0, len(clean), 4))


# ---- comparing, the same way the web page does ----
def tidy(s):
    return "\n".join(l.rstrip() for l in s.replace("\r\n", "\n").split("\n")).strip("\n")


def loose(s):
    return re.sub(r"\s+", " ", s.lower()).strip()


def matches(got, want, how, tolerance):
    if how == "exact":
        return got.replace("\r\n", "\n") == want
    if how == "loose":
        return loose(got) == loose(want)
    if how == "contains":
        return all(loose(w) in loose(got) for w in want.split("\n") if loose(w))
    if how == "pattern":
        return re.search(want, got, re.M) is not None
    if how == "numbers":
        a, b = ([float(x) for x in re.findall(r"-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?", s)] for s in (got, want))
        return len(a) == len(b) and all(abs(x - y) <= tolerance * max(1, abs(y)) for x, y in zip(a, b))
    return tidy(got) == tidy(want)


def seal(c, got):
    how = c.get("match", "lines")
    text = got.replace("\r\n", "\n") if how == "exact" else loose(got) if how == "loose" else tidy(got)
    return hashlib.sha256((c["salt"] + "\n" + text).encode()).hexdigest()


def brief(problem):
    """Help with the student's own code, without what the check ran."""
    if "\n" not in problem and problem.startswith(("This took", "Your program printed")):
        return problem
    if problem.startswith("The program crashed"):
        return problem.split(")")[0] + ")."
    if "Traceback" in problem or re.search(r"^\w*Error", problem.split("\n")[-1]):
        kind = re.match(r"\w+", problem.split("\n")[-1])
        lines = [m for m in re.findall(r'File "([^"]+)", line (\d+)', problem) if not m[0].startswith("<") and "/lib/" not in m[0]]
        where = " on line %s of %s" % (lines[-1][1], os.path.basename(lines[-1][0])) if lines else ""
        syntax = re.search(r"^(SyntaxError|IndentationError|TabError): .*", problem.split("\n")[-1])
        return (syntax.group(0) if syntax and "    raise " not in problem else kind.group(0) if kind and hasattr(builtins, kind.group(0)) else "Your code stopped with an error") + where
    errors = re.findall(r"^(\S+?):(\d+):\d+: (?:fatal )?error: (.*)$", problem, re.M)
    if errors:
        name, line, said = errors[0]
        return "This check could not use your code: " + said if name == "check" else "Line %s of %s: %s" % (line, name, said)
    return "Your code could not be built or run. Check that your names match the instructions."


def without_comments(source, language):
    pattern = r'("""[\s\S]*?"""|\'\'\'[\s\S]*?\'\'\'|"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\')|#[^\n]*' if language == "python" else r"('(?:''|[^'])*')|--[^\n]*|/\*[\s\S]*?\*/" if language == "sql" else r'("(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\')|//[^\n]*|/\*[\s\S]*?\*/'
    return re.sub(pattern, lambda m: m.group(1)[0] * 2 if m.group(1) else " ", source)


def uses(source, word, language):
    safe = r"\s+".join(re.escape(w) for w in word.split())
    return re.search((r"(?<!\w)" if re.match(r"\w", word) else "") + safe + (r"(?!\w)" if re.search(r"\w$", word) else ""), source, re.I if language == "sql" else 0) is not None


# ---- running ----
def launch(command, folder, stdin, limit):
    """Returns (output, problem)."""
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        def tame():
            try:
                import resource
                resource.setrlimit(resource.RLIMIT_FSIZE, (1 << 20, 1 << 20))
                resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
            except Exception:
                pass
        p = subprocess.Popen(command, cwd=folder, stdin=subprocess.PIPE, stdout=out, stderr=err, preexec_fn=tame, start_new_session=True)
        try:
            p.communicate((stdin or "").encode(), timeout=limit)
            slow = False
        except subprocess.TimeoutExpired:
            slow = True
            import signal
            os.killpg(p.pid, signal.SIGKILL)
            p.communicate()
        out.seek(0); err.seek(0)
        text, said = out.read(1 << 20).decode("utf-8", "replace"), err.read(1 << 16).decode("utf-8", "replace")
    if slow:
        return text, "This took longer than %g seconds, so it was stopped. Look for a loop that never ends." % limit
    if len(text) >= 1 << 20:
        return text[:2000], "Your program printed far more than expected, so it was stopped."
    if p.returncode < 0:
        import signal
        return text, "The program crashed (%s).%s" % (signal.Signals(-p.returncode).name, " " + said.strip() if said.strip() else "")
    if p.returncode and "Traceback" in said or "Error" in said and p.returncode:
        return text, said.strip()
    return text, None


PYTHON = '''
import ast, os, random, sys, io
main, check = sys.argv[1], sys.argv[2]
sys.path.insert(0, os.getcwd()); random.seed(0); keep = sys.stdout; sys.stdout = io.StringIO()
space = {"__name__": os.path.splitext(main)[0], "__file__": main}
exec(compile(open(main, encoding="utf-8-sig").read(), main, "exec"), space)
sys.stdout = keep
tree = ast.parse(check, "<check>"); last = tree.body.pop() if tree.body and isinstance(tree.body[-1], ast.Expr) else None
exec(compile(tree, "<check>", "exec"), space)
if last is not None:
    value = eval(compile(ast.Expression(last.value), "<check>", "eval"), space)
    if value is not None: print(repr(value))
'''


def short(said, folder):
    lines = [l for l in said.replace(folder + "/", "").split("\n") if "autograder_checks.cpp" not in l]
    first = next((i for i, l in enumerate(lines) if "error" in l), 0)
    return "\n".join(lines[first:first + 6])


def run_python(plan, files, folder, checks, tell):
    main = next((n for n in plan["submit"] if n.endswith(".py")), plan["submit"][0])
    for c in checks:
        name = c.get("file", main)
        command = [sys.executable, name] if c.get("code") is None else [sys.executable, "-c", PYTHON, name, c["code"]]
        tell(c, *launch(command, folder, c.get("stdin"), c.get("limit", plan["limit"])))


def run_cpp(plan, files, folder, checks, tell):
    compiler = shutil.which("g++") or shutil.which("clang++")
    if not compiler:
        stop("g++ is not installed here, so the checks cannot run. Use the web page, or add --no-checks.")
    header, source = re.compile(r"\.(h|hh|hpp|hxx|tpp|template)$", re.I), re.compile(r"\.(cpp|cc|cxx|c\+\+)$", re.I)
    here = [n for n in list(plan.get("given") or {}) + list(files) if header.search(n) or source.search(n)]
    included = set()
    for n in here:
        with open(os.path.join(folder, n), encoding="utf-8", errors="replace") as f:
            included.update(m.split("/")[-1] for m in re.findall(r'^\s*#\s*include\s*"([^"]+)"', f.read(), re.M))
    sources = [n for n in here if source.search(n) and n not in included]
    headers = [n for n in here if header.search(n) and n in files and n not in included]
    std = ["-std=" + plan.get("std", "c++20"), "-g", "-w", "-D_GLIBCXX_ASSERTIONS"]

    def build(parts, out):
        p = subprocess.run([compiler] + std + parts + ["-o", out], cwd=folder, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        return None if p.returncode == 0 else short(p.stdout.decode("utf-8", "replace"), folder)

    whole, part = [c for c in checks if c.get("code") is None], [c for c in checks if c.get("code") is not None]
    if whole:
        problem = build(sources, "program")
        for c in whole:
            tell(c, *(("", problem) if problem else launch(["./program"] + (c.get("args") or []), folder, c.get("stdin"), c.get("limit", plan["limit"]))))
    if part:
        direct = [] if headers else [n for n in sources if n in files]
        rest = [n for n in sources if n not in direct]
        top = "#include <iostream>\n#include <string>\n#include <vector>\n#include <sstream>\n#include <stdexcept>\n#include <iomanip>\n#include <cstdlib>\n#include <new>\n"
        top += "static long long autograder_blocks = 0;\nvoid* operator new(std::size_t n) { void* p = std::malloc(n ? n : 1); if (!p) throw std::bad_alloc(); ++autograder_blocks; return p; }\nvoid operator delete(void* p) noexcept { if (p) { --autograder_blocks; std::free(p); } }\nvoid operator delete(void* p, std::size_t) noexcept { if (p) { --autograder_blocks; std::free(p); } }\n"
        top += "#define main autograder_student_main\n" + "".join('#include "%s"\n' % n for n in headers or direct) + "#undef main\n"

        def body(i, c):
            code = c["code"].strip()
            inner = '#line 1 "check"\n%s\n' % ("std::cout << (%s) << '\\n';" % code if not re.search(r"[;{}]", code) else code)
            if c.get("leaks") is False:
                inner = '  long long before = autograder_blocks;\n  {\n%s  }\n  long long left = autograder_blocks - before;\n  if (left > 0) std::cout << "\\n[" << left << " block" << (left == 1 ? "" : "s") << " of memory never deleted]\\n";\n' % inner
            return "static void autograder_check_%d() {\n  using std::cout; using std::cin; using std::endl; using std::string; using std::vector;\n  std::cout << std::boolalpha;\n%s}\n" % (i, inner)

        def make(some):
            with open(os.path.join(folder, "autograder_checks.cpp"), "w", encoding="utf-8") as f:
                f.write(top + "".join(body(i, c) for i, c in some) + "int main(int, char** v) { switch (std::atoi(v[1])) { %s } }\n" % " ".join("case %d: autograder_check_%d(); break;" % (i, i) for i, _ in some))
            return build(["autograder_checks.cpp"] + (["-Dmain=main"] if not rest else []) + rest, "checks")

        numbered = list(enumerate(part))
        problem = make(numbered)
        for i, c in numbered:
            mine = make([(i, c)]) if problem and len(numbered) > 1 else problem
            tell(c, *(("", mine) if mine else launch(["./checks", str(i)], folder, c.get("stdin"), c.get("limit", plan["limit"]))))


def run_checks(plan, files):
    results, bold = {}, sys.stdout.isatty()
    mark = lambda ok: ("\033[1mPassed \033[0m" if bold else "Passed ") if ok else ("\033[1mNot yet\033[0m" if bold else "Not yet")

    def show(c, ok, notes=()):
        results[c["id"]] = ok
        print("  %s  %s (%g of %g)" % (mark(ok), c["name"], c["points"] if ok else 0, c["points"]))
        for n in notes:
            print(textwrap.indent(n.rstrip(), "           "))

    def tell(c, out, problem):
        if c.get("hidden"):
            ok = not problem and (seal(c, out) == c["answer"] if c.get("answer") else matches(out, c.get("expect", ""), c.get("match", "lines"), c.get("tolerance") or 1e-6))
            wanted = ["Expected:", textwrap.indent(c["expect"].strip()[:800] or "(nothing)", "  ")] if c.get("expect") is not None and not problem and not c.get("resultOnly") and c.get("match") != "pattern" else []
            return show(c, ok, [] if ok else [brief(problem) if problem else "Your code ran, but it gave a different answer."] + wanted + (["Hint: " + c["hint"]] if c.get("hint") else []))
        if problem:
            return show(c, False, [problem[-1500:]] + (["Hint: " + c["hint"]] if c.get("hint") else []))
        ok = matches(out, c.get("expect", ""), c.get("match", "lines"), c.get("tolerance") or 1e-6)
        notes = [] if ok else (["It ran:", textwrap.indent(c["code"].strip(), "  ")] if c.get("code") else []) + (["It typed in:", textwrap.indent(c["stdin"].strip(), "  ")] if (c.get("stdin") or "").strip() else []) + (["Expected:", textwrap.indent(c.get("expect", "").strip()[:800], "  ")] if c.get("match") != "pattern" else []) + ["Your output:", textwrap.indent(out.strip()[:800], "  ") if out.strip() else "  (nothing)"] + (["Hint: " + c["hint"]] if c.get("hint") else [])
        show(c, ok, notes)

    with tempfile.TemporaryDirectory(prefix="autograder_") as folder:
        for name, data in list({k: base64.b64decode(v) for k, v in (plan.get("given") or {}).items()}.items()) + [(k, v.encode()) for k, v in files.items()]:
            path = os.path.join(folder, name)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "wb") as f:
                f.write(data)
        every = "\n".join(without_comments(t, plan["language"]) for t in files.values())
        for p in plan["parts"]:
            if p.get("manual"):
                continue
            print("\n" + p["name"])
            live = []
            for c in p["checks"]:
                absent = [w for w in c.get("mustUse") or [] if not uses(every, w, plan["language"])]
                present = [w for w in c.get("mustNotUse") or [] if uses(every, w, plan["language"])]
                if (absent or present) and c.get("hidden"):
                    show(c, False, ["Look at the instructions again for what your code has to use or avoid."] + (["Hint: " + c["hint"]] if c.get("hint") else []))
                elif absent or present:
                    show(c, False, ["Your code needs to use %s." % " and ".join(absent)] if absent else ["Your code uses %s, which this assignment does not allow." % " and ".join(present)])
                elif (c.get("mustUse") or c.get("mustNotUse")) and all(c.get(k) is None for k in ("code", "expect", "stdin", "question")):
                    show(c, True)
                else:
                    live.append(c)
            if live:
                (run_python if plan["language"] == "python" else run_cpp)(plan, files, folder, live, tell)
    parts = []
    for p in plan["parts"]:
        if p.get("manual"):
            parts.append({"name": p["name"], "earned": None, "possible": p["points"], "manual": True})
        else:
            got = sum(c["points"] for c in p["checks"] if results.get(c["id"]))
            if p.get("allOrNothing") and not all(results.get(c["id"]) for c in p["checks"]):
                got = 0
            parts.append({"name": p["name"], "earned": round(got, 2), "possible": round(sum(c["points"] for c in p["checks"]), 2)})
    return {"parts": parts, "earned": round(sum(p["earned"] or 0 for p in parts), 2), "possible": round(sum(p["possible"] for p in parts), 2)}


# ---- the certificate ----
def rc4(key, data):
    s, j, out = list(range(256)), 0, bytearray()
    for i in range(256):
        j = (j + s[i] + key[i % len(key)]) % 256
        s[i], s[j] = s[j], s[i]
    i = j = 0
    for b in data:
        i = (i + 1) % 256; j = (j + s[i]) % 256
        s[i], s[j] = s[j], s[i]
        out.append(b ^ s[(s[i] + s[j]) % 256])
    return bytes(out)


def make_pdf(rows, title, author, record):
    """A one-page tagged PDF, locked against editing, with the submission record attached."""
    pad = bytes.fromhex("28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A")
    md5 = lambda b: hashlib.md5(b).digest()
    file_id, rights = os.urandom(16), -1340
    owner = md5(os.urandom(32))
    for _ in range(50):
        owner = md5(owner)
    o = pad
    for i in range(20):
        o = rc4(bytes(b ^ i for b in owner), o)
    key = md5(pad + o + struct.pack("<i", rights) + file_id)
    for _ in range(50):
        key = md5(key)
    u = md5(pad + file_id)
    for i in range(20):
        u = rc4(bytes(b ^ i for b in key), u)
    u += b"\0" * 16
    objects = {}
    lock = lambda n, data: rc4(md5(key + struct.pack("<I", n)[:3] + b"\0\0")[:16], data)
    hexed = lambda b: b"<" + b.hex().encode() + b">"
    text = lambda n, s: hexed(lock(n, b"\xfe\xff" + s.encode("utf-16-be")))

    def stream(n, data, extra=b""):
        data = lock(n, zlib.compress(data, 9))
        objects[n] = b"<< /Length %d /Filter /FlateDecode%s >>\nstream\n" % (len(data), extra) + data + b"\nendstream"

    safe = lambda s: s.encode("cp1252", "replace").replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)")
    page, kids, y = [b"/Artifact BMC 0 g 0 726 612 66 re f 0.659 0.043 0.141 rg 0 720 612 6 re f EMC"], [], 690
    marked = lambda tag, body: (kids.append(tag), page.append(b"/%s << /MCID %d >> BDC %s EMC" % (tag, len(kids) - 1, body)))
    marked(b"H1", b"BT 1 g /F2 25 Tf 60 749 Td (Submission Certificate) Tj ET")
    for kind, left, right in rows:
        size = {"name": 20, "head": 14}.get(kind, 12)
        for k, line in enumerate(textwrap.wrap(left, 85) or [""]):
            y -= size * 1.55 if k == 0 else size * 1.25
            words = b"BT 0 g /%s %d Tf 60 %.1f Td (%s) Tj ET" % (b"F2" if kind in ("name", "head", "pair") else b"F1", size, y, safe(line))
            if right and k == 0:
                words += b" BT /F1 12 Tf 205 %.1f Td (%s) Tj ET" % (y, safe(right[:70]))
            marked(b"H2" if kind == "head" else b"P", words)
        y -= {"name": 4, "head": 2, "gap": 0}.get(kind, 0)
    data = zlib.compress(record, 9)
    first = 12
    refs = b" ".join(b"%d 0 R" % (first + i) for i in range(len(kids)))
    objects[1] = b"<< /Type /Catalog /Pages 2 0 R /Lang " + text(1, "en-US") + b" /MarkInfo << /Marked true >> /StructTreeRoot 9 0 R /ViewerPreferences << /DisplayDocTitle true >> /Names << /EmbeddedFiles << /Names [" + hexed(lock(1, b"submission.json")) + b" 7 0 R] >> >> /AF [7 0 R] >>"
    objects[2] = b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>"
    objects[3] = b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /StructParents 0 /Tabs /S /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>"
    stream(4, b"\n".join(page))
    objects[5] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
    objects[6] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"
    objects[7] = b"<< /Type /Filespec /F " + hexed(lock(7, b"submission.json")) + b" /UF " + text(7, "submission.json") + b" /EF << /F 8 0 R /UF 8 0 R >> /AFRelationship /Data >>"
    stream(8, record, b" /Type /EmbeddedFile /Subtype /application#2Fjson")
    objects[9] = b"<< /Type /StructTreeRoot /K [10 0 R] /ParentTree << /Nums [0 [" + refs + b"]] >> /ParentTreeNextKey 1 >>"
    objects[10] = b"<< /Type /StructElem /S /Document /P 9 0 R /K [" + refs + b"] >>"
    objects[11] = b"<< /Title " + text(11, title) + b" /Author " + text(11, author) + b" /Creator " + text(11, "Autograder") + b" >>"
    for i, tag in enumerate(kids):
        objects[first + i] = b"<< /Type /StructElem /S /%s /P 10 0 R /K << /Type /MCR /Pg 3 0 R /MCID %d >> >>" % (tag, i)
    out, at = bytearray(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n"), {}
    for n in sorted(objects):
        at[n] = len(out)
        out += b"%d 0 obj\n" % n + objects[n] + b"\nendobj\n"
    start = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1) + b"".join(b"%010d 00000 n \n" % at[n] for n in sorted(objects))
    out += b"trailer\n<< /Size %d /Root 1 0 R /Info 11 0 R /ID [%s %s] /Encrypt << /Filter /Standard /V 2 /R 3 /Length 128 /P %d /O %s /U %s >> >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, hexed(file_id), hexed(file_id), rights, hexed(o), hexed(u), start)
    return bytes(out)


def when(iso, zone):
    t = datetime.datetime.strptime(iso[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=datetime.timezone.utc)
    try:
        from zoneinfo import ZoneInfo
        t = t.astimezone(ZoneInfo(zone))
    except Exception:
        t = t.astimezone()
    return "%s, %s %d, %d at %d:%02d %s %s" % (t.strftime("%A"), t.strftime("%B"), t.day, t.year, t.hour % 12 or 12, t.minute, "AM" if t.hour < 12 else "PM", t.strftime("%Z"))


def standing(plan, iso):
    """The clock times are all in the same form, so they compare as text."""
    if not plan.get("due"):
        return "No due date"
    if iso > plan["due"]:
        if plan.get("late") is None or iso > plan["late"]:
            return "After the last day"
        gap = datetime.datetime.strptime(iso[:19], "%Y-%m-%dT%H:%M:%S") - datetime.datetime.strptime(plan["due"][:19], "%Y-%m-%dT%H:%M:%S")
        days = max(1, -(-int(gap.total_seconds()) // 86400))
        return "Late by %d day%s" % (days, "" if days == 1 else "s")
    return "Early" if plan.get("early") and iso <= plan["early"] else "On time"


def main():
    a = argparse.ArgumentParser(prog="submit.py", description="Run an assignment's checks and make a certificate.")
    a.add_argument("code", help="the assignment code")
    a.add_argument("files", nargs="*", help="your code files")
    a.add_argument("--name", help="your name, as it appears in Blackboard")
    a.add_argument("--user", help="your YSU username")
    a.add_argument("--yes", action="store_true", help="make the certificate without asking")
    a.add_argument("--no-checks", action="store_true", help="skip the checks")
    given = a.parse_args()
    plan, code = open_assignment(given.code)
    print(plan["title"] + ("\nDue " + when(plan["due"], plan["zone"]) if plan.get("due") else ""))
    files = {}
    for want in plan["submit"]:
        found = [f for f in given.files if os.path.basename(f).lower() == want.lower()] or ([want] if os.path.isfile(want) else [])
        if not found and len(plan["submit"]) == 1 and len(given.files) == 1 and given.files[0].split(".")[-1].lower() == want.split(".")[-1].lower():
            found = given.files
        if not found:
            stop("This assignment needs %s. Add %s to the end of the command." % (" and ".join(plan["submit"]), want))
        try:
            with open(found[-1], "rb") as f:
                files[want] = f.read(500001).decode("utf-8", "replace").replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff")
        except OSError as e:
            stop("%s could not be opened. %s." % (found[-1], e.strerror))
    if plan["language"] == "sql" or given.no_checks:
        if plan["language"] == "sql":
            print("\nSQL checks only run on the web page. You can still submit from here.")
        result = {"parts": [], "earned": 0, "possible": plan["visiblePoints"], "unrun": True}
    else:
        result = run_checks(plan, files)
        print("\n%g of %g points" % (result["earned"], result["possible"]) + (". Another %g will be decided after you submit." % plan["hiddenPoints"] if plan.get("hiddenPoints") else "."))
    if not given.yes and not ask("\nMake a certificate for this code? Type y or n", "n").lower().startswith("y"):
        return
    name = " ".join((given.name or ask("Your name, as it appears in Blackboard")).split())
    user = (given.user or ask("Your YSU username", getpass.getuser())).strip().lower().split("@")[0]
    if len(name) < 2 or not re.match(r"^[a-z0-9._-]{2,}$", user):
        stop("A name and a YSU username are both needed.")
    made = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    number = str(uuid.uuid4())
    receipt = json.dumps({"version": 1, "assignment": {"slug": plan["slug"], "title": plan["title"], "course": plan.get("course", ""), "code": code}, "student": {"name": name, "username": user}, "files": [{"name": n, "sha256": hashlib.sha256(t.encode()).hexdigest(), "text": t} for n, t in files.items()], "score": result, "via": "terminal", "made": made, "number": number}, ensure_ascii=False)
    stamp = None
    try:
        service = json.loads(fetch(SITE + "/config.json").decode()).get("stamp")
        if service:
            digest = hashlib.sha256(receipt.encode()).hexdigest()
            answer = json.loads(fetch(service, json.dumps({"digest": digest}).encode()).decode())
            stamp = {"digest": digest, "time": answer["time"], "signature": answer["signature"]}
    except (OSError, ValueError, KeyError):
        pass
    time = stamp["time"] if stamp else made
    rows = [("name", name, ""), ("text", user + (", " + plan["course"] if plan.get("course") else ""), ""), ("text", "", ""), ("pair", "Assignment", plan["title"]), ("pair", "Assignment code", code), ("pair", "Submitted", when(time, plan["zone"]) + ("" if stamp else ", by this device's clock")), ("pair", "Standing", standing(plan, time)), ("pair", "Certificate number", number[:13].upper()), ("text", "", ""), ("head", "Points from the checks you can see", "")]
    rows += [("text", "%s: %s" % (p["name"], "graded by hand" if p.get("manual") else "%g of %g" % (p["earned"], p["possible"])), "") for p in result["parts"]]
    rows += [("text", "The checks were not run before this was submitted.", "")] if result.get("unrun") else [("pair", "Total", "%g of %g" % (result["earned"], result["possible"]))]
    if plan.get("hiddenPoints"):
        rows.append(("text", "Another %g points will be decided after you submit." % plan["hiddenPoints"], ""))
    rows += [("text", "", ""), ("head", "Files", "")] + [("text", "%s, %d lines" % (n, len(t.rstrip("\n").split("\n"))), "") for n, t in files.items()]
    rows += [("text", "", ""), ("text", "To finish, upload this certificate and your code to Blackboard.", "")]
    out = "%s_certificate_%s.pdf" % (plan["slug"], re.sub(r"[^a-z0-9]", "_", user))
    with open(out, "wb") as f:
        f.write(make_pdf(rows, plan["title"] + ": submission certificate", name, json.dumps({"receipt": receipt, "stamp": stamp}).encode()))
    print("\nMade %s.\nTo finish, upload it and %s to Blackboard." % (out, " and ".join(files)))
    if not stamp:
        print("The time service could not be reached, so upload it right away. Blackboard's time will be used.")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        stop("Stopped. No certificate was made.")
