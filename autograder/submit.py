#!/usr/bin/env python3
"""Runs an assignment's checks in the terminal. submit_autograder.sh downloads and starts this.

Needs only Python 3.6 or newer, openssl, and g++ for C++ assignments."""
import argparse, base64, builtins, datetime, gzip, hashlib, hmac, json, os, re, shutil, subprocess, sys, tempfile, textwrap, urllib.error, urllib.request

SITE = os.environ.get("AUTOGRADER_SITE", "https://zwhile.prof/autograder")


def stop(message):
    sys.exit("\n" + message)


def fetch(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "autograder/2.0"}), timeout=20) as r:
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
        stop("There is no terminal to answer in. Fix the file names and run this again.\n" + question)


def open_assignment(code):
    clean = re.sub(r"[^A-Z0-9]", "", code.upper())[:40]
    master = hashlib.pbkdf2_hmac("sha256", clean.encode(), b"autograder assignment v1", 600000)
    part = lambda label: hmac.new(master, label, hashlib.sha256).digest()
    try:
        data = fetch("%s/assignments/%s.bin" % (SITE, part(b"name").hex()[:24]))
    except urllib.error.HTTPError as e:
        stop("That code does not match an assignment. Check it against Blackboard." if e.code == 404 else "The assignment could not be downloaded (error %d)." % e.code)
    except OSError:
        stop("The assignment could not be downloaded. Check your internet connection.")
    front, tag = data[:-32], data[-32:]
    if not hmac.compare_digest(hmac.new(part(b"check"), front, hashlib.sha256).digest(), tag):
        stop("The assignment did not download correctly. Try again.")
    if not shutil.which("openssl"):
        stop("This needs the openssl program, which is not installed here. Use the web page instead.")
    plain = subprocess.run(["openssl", "enc", "-d", "-aes-256-ctr", "-K", part(b"lock").hex(), "-iv", front[:16].hex()], input=front[16:], stdout=subprocess.PIPE, check=True).stdout
    return json.loads(gzip.decompress(plain).decode())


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
        return (syntax.group(0) if syntax and "    raise " not in problem else kind.group(0) if kind and hasattr(builtins, kind.group(0)) else "Your code stopped with an error") + (where.replace(" on ", " near ", 1) if syntax else where)
    errors = re.findall(r"^(\S+?):(\d+):\d+: (?:fatal )?error: (.*)$", problem, re.M)
    if errors:
        name, line, said = errors[0]
        return "This check could not use your code: " + said if name == "check" else "Syntax error near line %s of %s: %s\nThe mistake can also be above that line." % (line, name, said)
    return "Your code could not be built or run. Check that your names match the assignment."


def without_comments(source, language):
    pattern = r'("""[\s\S]*?"""|\'\'\'[\s\S]*?\'\'\'|"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\')|#[^\n]*' if language == "python" else r"('(?:''|[^'])*')|--[^\n]*|/\*[\s\S]*?\*/" if language == "sql" else r'("(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\')|//[^\n]*|/\*[\s\S]*?\*/'
    return re.sub(pattern, lambda m: m.group(1)[0] * 2 if m.group(1) else " ", source)


def uses(source, word, language):
    safe = r"\s+".join(re.escape(w) for w in word.split())
    return re.search((r"(?<!\w)" if re.match(r"\w", word) else "") + safe + (r"(?!\w)" if re.search(r"\w$", word) else ""), source, re.I if language == "sql" else 0) is not None


# ---- running ----
def launch(command, folder, stdin, limit, strict=False):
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
    if strict and p.returncode:
        return text, "The tests ended with exit code %d." % p.returncode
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


RUN_TESTS = """
import unittest as _u
for _n, _f in list(globals().items()):
    if _n.startswith("test") and callable(_f) and not isinstance(_f, type):
        _f()
_r = _u.TestResult()
for _c in list(globals().values()):
    if isinstance(_c, type) and issubclass(_c, _u.TestCase) and _c is not _u.TestCase:
        _u.defaultTestLoader.loadTestsFromTestCase(_c).run(_r)
if _r.failures or _r.errors:
    raise AssertionError((_r.failures + _r.errors)[0][1].strip().splitlines()[-1])
"""


def own_tests(plan, files, folder, limit):
    """Runs the student's tests on the student's code. Returns a problem, or None."""
    tests = plan["tests"]
    if plan["language"] == "python":
        return launch([sys.executable, "-c", PYTHON, tests, RUN_TESTS], folder, "", limit)[1]
    compiler = shutil.which("g++") or shutil.which("clang++")
    if not compiler:
        return "g++ is not installed here, so the tests cannot run."
    every = {n: base64.b64decode(v).decode("utf-8", "replace") for n, v in (plan.get("given") or {}).items()}
    every.update(files)
    included = {m.split("/")[-1] for t in every.values() for m in re.findall(r'^\s*#\s*include\s*"([^"]+)"', t, re.M)}
    rest = [n for n, t in every.items() if n != tests and re.search(r"\.(cpp|cc|cxx|c\+\+)$", n, re.I) and n not in included and not re.search(r"\bmain\s*\(", without_comments(t, "cpp"))]
    p = subprocess.run([compiler, "-std=" + plan.get("std", "c++20"), "-g", "-w", "-D_GLIBCXX_ASSERTIONS", tests] + rest + ["-o", "own_tests"], cwd=folder, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if p.returncode:
        return short(p.stdout.decode("utf-8", "replace"), folder)
    return launch(["./own_tests"], folder, "", limit, strict=True)[1]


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
        stop("g++ is not installed here, so the checks cannot run. Use the web page instead.")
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
    web = []
    results, bold, last = {}, sys.stdout.isatty(), [None]
    mark = lambda ok: ("\033[1mPassed     \033[0m" if bold else "Passed     ") if ok else ("\033[1mNot passed\033[0m" if bold else "Not passed")

    def show(c, ok, notes=()):
        results[c["id"]] = ok
        print("  %s  %s (%g of %g)" % (mark(ok), c["name"], c["points"] if ok else 0, c["points"]))
        for n in notes:
            print(textwrap.indent(n.rstrip(), "              "))

    def tell(c, out, problem):
        if c.get("hidden"):
            ok = not problem and (seal(c, out) == c["answer"] if c.get("answer") else matches(out, c.get("expect", ""), c.get("match", "lines"), c.get("tolerance") or 1e-6))
            wanted = ["Expected:", textwrap.indent(c["expect"].strip()[:800] or "(nothing)", "  ")] if c.get("expect") is not None and not problem and not c.get("resultOnly") and c.get("match") != "pattern" else []
            said = brief(problem) if problem else None
            if said and said == last[0] and ("near line" in said):
                return show(c, False, ["Same error as above."])
            last[0] = said
            return show(c, ok, [] if ok else [said if problem else "Your code ran, but the answer was different."] + wanted + (["Hint: " + c["hint"]] if c.get("hint") else []))
        if problem:
            return show(c, False, [problem[-1500:]] + (["Hint: " + c["hint"]] if c.get("hint") else []))
        ok = matches(out, c.get("expect", ""), c.get("match", "lines"), c.get("tolerance") or 1e-6)
        notes = [] if ok else (["Code the check ran:", textwrap.indent(c["code"].strip(), "  ")] if c.get("code") else []) + (["Input:", textwrap.indent(c["stdin"].strip(), "  ")] if (c.get("stdin") or "").strip() else []) + (["Expected:", textwrap.indent(c.get("expect", "").strip()[:800], "  ")] if c.get("match") != "pattern" else []) + ["Your output:", textwrap.indent(out.strip()[:800], "  ") if out.strip() else "  (nothing)"] + (["Hint: " + c["hint"]] if c.get("hint") else [])
        show(c, ok, notes)

    with tempfile.TemporaryDirectory(prefix="autograder_") as folder:
        for name, data in list({k: base64.b64decode(v) for k, v in (plan.get("given") or {}).items()}.items()) + [(k, v.encode()) for k, v in files.items()]:
            path = os.path.join(folder, name)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "wb") as f:
                f.write(data)
        code = {n: t for n, t in files.items() if n != plan.get("tests")}
        every = "\n".join(without_comments(t, plan["language"]) for t in code.values())
        plain = dict(plan, submit=[n for n in plan["submit"] if n != plan.get("tests")])
        for p in plan["parts"]:
            if p.get("manual"):
                continue
            if not any(c.get("testsOn", "own") == "own" for c in p["checks"]):
                web.extend(p["checks"])
                continue
            print("\n" + p["name"])
            live = []
            for c in p["checks"]:
                if c.get("testsOn") and c["testsOn"] != "own":
                    web.append(c)
                    continue
                if c.get("testsOn"):
                    said = own_tests(plan, files, folder, c.get("limit", plan["limit"]))
                    show(c, not said, [said[-1500:]] if said else [])
                    continue
                absent = [w for w in c.get("mustUse") or [] if not uses(every, w, plan["language"])]
                present = [w for w in c.get("mustNotUse") or [] if uses(every, w, plan["language"])]
                if (absent or present) and c.get("hidden"):
                    show(c, False, ["Look at the assignment again for what your code has to use or avoid."] + (["Hint: " + c["hint"]] if c.get("hint") else []))
                elif absent or present:
                    show(c, False, ["Your code needs to use %s." % " and ".join(absent)] if absent else ["Your code uses %s, which this assignment does not allow." % " and ".join(present)])
                elif (c.get("mustUse") or c.get("mustNotUse")) and all(c.get(k) is None for k in ("code", "expect", "stdin", "question")):
                    show(c, True)
                else:
                    live.append(c)
            if live:
                (run_python if plan["language"] == "python" else run_cpp)(plain, code, folder, live, tell)
    parts = []
    for p in plan["parts"]:
        if p.get("manual"):
            parts.append({"name": p["name"], "earned": None, "possible": p["points"], "manual": True})
        else:
            p = dict(p, checks=[c for c in p["checks"] if c not in web])
            got = sum(c["points"] for c in p["checks"] if results.get(c["id"]))
            if p.get("allOrNothing") and not all(results.get(c["id"]) for c in p["checks"]):
                got = 0
            parts.append({"name": p["name"], "earned": round(got, 2), "possible": round(sum(c["points"] for c in p["checks"]), 2)})
    return {"web": web, "parts": parts, "earned": round(sum(p["earned"] or 0 for p in parts), 2), "possible": round(sum(p["possible"] for p in parts if p["earned"] is not None), 2)}


# ---- the names an assignment asks for, found the same way the web page does ----
def names_in(files, language):
    found = {}
    for source in files.values():
        t = without_comments(source, language)
        if language == "python":
            rules = [(r"^[ \t]*class[ \t]+(\w+)", "class"), (r"^[ \t]*(?:async[ \t]+)?def[ \t]+(\w+)", "function"), (r"^(\w+)[ \t]*(?::[^=\n]+)?=(?!=)", "name")]
            for words in re.findall(r"^[ \t]*(?:from\s+\S+\s+)?import\s+([^\n]+)", t, re.M):
                for w in re.findall(r"\w+", words):
                    found.setdefault(w, "name")
        else:
            rules = [(r"\b(?:class|struct|union|enum(?:\s+(?:class|struct))?)\s+(\w+)(?=[^;(){}]*\{)", "class"), (r"\busing\s+(\w+)\s*=", "class"), (r"([A-Za-z_]\w*)\s*\((?:[^(){};]|\([^(){};]*\))*\)\s*(?:(?:const|noexcept|override|final|&{1,2})\s*)*(?:->\s*[^{};]+)?\{", "function"), (r"\bauto\s+(\w+)\s*=\s*\[", "function")]
        for rule, kind in rules:
            for name in re.findall(rule, t, re.M):
                if name not in ("if", "for", "while", "switch", "catch", "return", "sizeof"):
                    found.setdefault(name, kind)
    return found


# ---- deadlines ----
def when(iso, zone):
    t = datetime.datetime.strptime(iso[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=datetime.timezone.utc)
    try:
        from zoneinfo import ZoneInfo
        t = t.astimezone(ZoneInfo(zone))
    except Exception:
        t = t.astimezone()
    return "%s, %s %d, %d at %d:%02d %s %s" % (t.strftime("%A"), t.strftime("%B"), t.day, t.year, t.hour % 12 or 12, t.minute, "AM" if t.hour < 12 else "PM", t.strftime("%Z"))


def left(until, now):
    at = lambda iso: datetime.datetime.strptime(iso[:19], "%Y-%m-%dT%H:%M:%S")
    minutes = int((at(until) - at(now)).total_seconds() // 60)
    say = lambda n, word: "%d %s%s" % (n, word, "" if n == 1 else "s") if n else ""
    if minutes < 1:
        return "less than a minute"
    d, h, m = minutes // 1440, minutes % 1440 // 60, minutes % 60
    return ", ".join(x for x in ([say(d, "day"), say(h, "hour")] if d else [say(h, "hour"), say(m, "minute")]) if x)


def deadline(plan):
    """One line on where things are now. The times are all in the same form, so they compare as text."""
    if not plan.get("due"):
        return "No due date"
    now, late = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"), plan.get("lateDays") or []
    if plan.get("early") and now <= plan["early"]:
        return "Early until %s (%s left)" % (when(plan["early"], plan["zone"]), left(plan["early"], now))
    if now <= plan["due"]:
        return "Due %s (%s left)" % (when(plan["due"], plan["zone"]), left(plan["due"], now))
    for i, d in enumerate(late):
        if now <= d["until"]:
            drop = ", and that drops to %g%% in %s" % (late[i + 1]["cap"], left(d["until"], now)) if i + 1 < len(late) else ""
            return "Late. If you submit now, your grade is capped at %g%%%s.\nLast day: %s (%s left)" % (d["cap"], drop, when(late[-1]["until"], plan["zone"]), left(late[-1]["until"], now))
    return "The last day to submit has passed."


def yes(question):
    return ask(question + " Type y or n", "n").lower().startswith("y")


def main():
    a = argparse.ArgumentParser(prog="submit_autograder.sh", description="Runs an assignment's checks. It does not submit anything.")
    a.add_argument("code", help="the assignment code")
    a.add_argument("files", nargs="*", help="your code files")
    given = a.parse_args()
    plan = open_assignment(given.code)
    print("%s\n%s" % (plan["title"], deadline(plan)))
    if plan["language"] == "sql":
        stop("SQL checks only run on the web page: %s" % SITE)
    for f in given.files:
        if not os.path.isfile(f):
            stop("There is no file called %s here. Check the spelling, or go to the folder that has it." % f)
    needed, chosen = plan["submit"], {os.path.basename(f): f for f in given.files}
    if not given.files:
        chosen = {n: n for n in needed if os.path.isfile(n)}
    paths = {n: chosen.pop(n) for n in needed if n in chosen}
    ending = lambda n: n.split(".")[-1].lower()
    for name, path in list(chosen.items()):
        for want in [n for n in needed if n not in paths and ending(n) == ending(name)]:
            if yes("\n%s does not match a file name in this assignment. Use it as %s?" % (name, want)):
                print("Rename it to %s before you upload it to Blackboard." % want)
                paths[want] = chosen.pop(name)
                break
    absent = [n for n in needed if n not in paths]
    if absent:
        stop("Missing: %s. This assignment needs %s." % (", ".join(absent), " and ".join(needed)))
    if chosen:
        print("\nLeft out, because this assignment needs only %s: %s" % (" and ".join(needed), ", ".join(chosen)))
    files = {}
    for name, path in paths.items():
        try:
            with open(path, "rb") as f:
                files[name] = f.read(500001).decode("utf-8", "replace").replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff")
        except OSError as e:
            stop("%s could not be opened. %s." % (path, e.strerror))
    has = names_in({n: t for n, t in files.items() if n != plan.get("tests")}, plan["language"])
    missing = [r for r in plan.get("required") or [] if r["name"] not in has]
    if missing:
        print("\nYour code is missing something this assignment asks for:")
        for r in missing:
            close = next((n for n in has if n.lower() == r["name"].lower()), None)
            print("  There is no %s called %s.%s" % (r["kind"], r["name"], " Your code has %s, and capital letters count." % close if close else ""))
        if sys.stdin.isatty() and not yes("\nSome checks will probably fail. Run them anyway?"):
            return
    print()
    result = run_checks(plan, files)
    print("\n%g of %g points on these checks" % (result["earned"], result["possible"]))
    by_hand = sum(p["points"] for p in plan["parts"] if p.get("manual"))
    rest = (["%g from checks that are not shown here" % plan["hiddenPoints"]] if plan.get("hiddenPoints") else []) + (["%g from the checks on your tests, which are listed on the web page" % plan["testPoints"]] if plan.get("testPoints") else []) + (["%g that I grade by hand" % by_hand] if by_hand else [])
    if result["web"]:
        rest.append("%g from running your tests on my versions, which only the web page can do" % sum(c["points"] for c in result["web"]))
    if rest:
        print("This is not your final grade. There are also points to come: %s." % " and ".join(rest))
    print("\nNothing has been submitted. You must upload %s to Blackboard." % " and ".join(needed))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        stop("Stopped.")
