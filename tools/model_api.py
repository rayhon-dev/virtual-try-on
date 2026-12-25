#!/usr/bin/env python3
"""
Client for the 3D model API (https://api.saydullayev.uz): text and/or photos -> .glb / .fbx / .blend.

The token is read ONLY from the environment variable MODEL_API_TOKEN. It is never printed, logged or saved.
Give it in the terminal so it stays out of the shell history and the screen:

    read -rs MODEL_API_TOKEN && export MODEL_API_TOKEN

Commands (run from the project folder):

    python3 tools/model_api.py prep  assets/demo-avatars/plus-female.webp -o assets/3d-test/inputs
        convert pictures to JPG (the API accepts only JPG or HEIC, up to 20 MB each, 4 pictures)

    python3 tools/model_api.py create -p "text..." -i front.jpg -i side.jpg -i back.jpg
        order a model (pictures optional, text optional when there are pictures); prints the job_id and waits
        for it (use --no-wait to only order), then downloads glb/fbx/blend into assets/3d-test/

    python3 tools/model_api.py revise JOB_ID -p "make the collar wider"     (needs a prompt; pictures optional)
    python3 tools/model_api.py wait JOB_ID        wait for a job and download its files
    python3 tools/model_api.py status JOB_ID      one status check
    python3 tools/model_api.py list               the last 100 jobs, newest first

Every ordered job is also noted in assets/3d-test/jobs.json (id, prompt, time) so a job_id is never lost.
Only photos of people who agreed (or of fictional/AI people such as the demo avatars) should be sent.
"""
import argparse
import hashlib
import json
import os
import sys
import time

API = "https://api.saydullayev.uz"
OUT_DEFAULT = os.path.join("assets", "3d-test")
UA = "fitcheck-model-client/1.0"  # Cloudflare blocks some default library User-Agents
MAX_IMG = 20 * 1024 * 1024
MAX_TOTAL = 60 * 1024 * 1024


def die(msg):
    print(f"ERROR: {msg}", file=sys.stderr)
    sys.exit(1)


try:
    import requests
except ImportError:  # pragma: no cover
    die("the 'requests' package is missing: pip install requests")


def session():
    token = os.environ.get("MODEL_API_TOKEN", "").strip()
    if not token:
        die("MODEL_API_TOKEN is not set. Run:  read -rs MODEL_API_TOKEN && export MODEL_API_TOKEN")
    s = requests.Session()
    s.headers["Authorization"] = "Bearer " + token
    s.headers["User-Agent"] = UA
    return s


def call(s, method, path, tries=60, **kw):
    """429/503: wait Retry-After. GET: also retry on 5xx and network errors. POST is never re-sent after a network
    error (that could order the model twice): check `list` first."""
    for _ in range(tries):
        try:
            r = s.request(method, API + path, timeout=120, **kw)
        except requests.RequestException as e:
            if method != "GET":
                die(f"network error during {method} {path} ({type(e).__name__}). Run `list` before ordering again, "
                    "the order may have gone through.")
            time.sleep(30)
            continue
        if r.status_code in (429, 503) or (method == "GET" and r.status_code >= 500):
            time.sleep(int(r.headers.get("Retry-After", 30)))
            continue
        if r.status_code == 401:
            die("401: the token is missing or wrong. Do not retry; check MODEL_API_TOKEN.")
        if not r.ok:
            try:
                detail = r.json().get("error", r.text[:200])
            except ValueError:
                detail = r.text[:200]
            die(f"{r.status_code}: {detail}")
        return r
    die(f"gave up waiting: {method} {path}")


def check_images(paths):
    total = 0
    if len(paths) > 4:
        die("at most 4 pictures")
    for p in paths:
        if not os.path.isfile(p):
            die(f"no such file: {p}")
        with open(p, "rb") as f:
            head = f.read(16)
        is_jpg = head[:3] == b"\xff\xd8\xff"
        is_heic = head[4:8] == b"ftyp"
        if not (is_jpg or is_heic):
            die(f"{p}: the API accepts only JPG or HEIC. Convert it first:  python3 tools/model_api.py prep {p}")
        size = os.path.getsize(p)
        if size > MAX_IMG:
            die(f"{p}: {size // 1024 // 1024} MB is over the 20 MB limit")
        total += size
    if total > MAX_TOTAL:
        die("pictures together are over 60 MB")


def note_job(job_id, prompt, images, kind, out):
    os.makedirs(out, exist_ok=True)
    path = os.path.join(out, "jobs.json")
    try:
        with open(path) as f:
            jobs = json.load(f)
    except (OSError, ValueError):
        jobs = []
    jobs.append({"job_id": job_id, "kind": kind, "prompt": prompt, "images": [os.path.basename(i) for i in images],
                 "time": time.strftime("%Y-%m-%d %H:%M:%S")})
    with open(path, "w") as f:
        json.dump(jobs, f, indent=2, ensure_ascii=False)


def order(s, path, prompt, images, kind, out):
    check_images(images)
    if images:
        handles = [open(p, "rb") for p in images]
        try:
            files = [("image", (os.path.basename(p), h)) for p, h in zip(images, handles)]
            r = call(s, "POST", path, data={"prompt": prompt or ""}, files=files)
        finally:
            for h in handles:
                h.close()
    else:
        if not prompt:
            die("a prompt is needed when there are no pictures")
        r = call(s, "POST", path, json={"prompt": prompt})
    job_id = r.json()["job_id"]
    note_job(job_id, prompt, images, kind, out)
    print(f"ordered: job_id = {job_id}")
    return job_id


def wait(s, job_id, timeout=3600):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        job = call(s, "GET", f"/v1/jobs/{job_id}").json()
        if job["status"] != last:
            print(f"  status: {job['status']}")
            last = job["status"]
        if job["status"] == "success":
            return job
        if job["status"] == "failed":
            die(f"the job failed: {job.get('error')}")
        time.sleep(15)
    die(f"still not ready after {timeout // 60} min. Check later:  python3 tools/model_api.py wait {job_id}")


def download(s, job, out):
    os.makedirs(out, exist_ok=True)
    for ext, info in job["files"].items():
        data = call(s, "GET", info["path"]).content
        if hashlib.sha256(data).hexdigest() != info["sha256"]:
            die(f"{ext}: the downloaded file does not match its sha256, try again")
        target = os.path.join(out, f"{job['job_id']}.{ext}")
        with open(target, "wb") as f:
            f.write(data)
        print(f"  saved {target} ({len(data) // 1024} KB)")


def cmd_prep(args):
    try:
        from PIL import Image, ImageOps
    except ImportError:
        die("Pillow is missing: pip install pillow")
    os.makedirs(args.out, exist_ok=True)
    for p in args.files:
        im = ImageOps.exif_transpose(Image.open(p))
        if im.mode in ("RGBA", "LA", "P"):
            im = im.convert("RGBA")
            bg = Image.new("RGB", im.size, (255, 255, 255))  # transparent -> white background
            bg.paste(im, mask=im.split()[-1])
            im = bg
        else:
            im = im.convert("RGB")
        im.thumbnail((2048, 2048))
        target = os.path.join(args.out, os.path.splitext(os.path.basename(p))[0] + ".jpg")
        im.save(target, "JPEG", quality=92)
        print(f"  {p} -> {target} ({im.size[0]}x{im.size[1]})")


def main():
    ap = argparse.ArgumentParser(description="3D model API client (token from MODEL_API_TOKEN)")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("prep"); p.add_argument("files", nargs="+"); p.add_argument("-o", "--out", default=os.path.join(OUT_DEFAULT, "inputs"))
    for name in ("create", "revise"):
        p = sub.add_parser(name)
        if name == "revise":
            p.add_argument("job_id")
        p.add_argument("-p", "--prompt", default="")
        p.add_argument("-i", "--image", action="append", default=[])
        p.add_argument("-o", "--out", default=OUT_DEFAULT)
        p.add_argument("--no-wait", action="store_true")
    for name in ("wait", "status"):
        p = sub.add_parser(name); p.add_argument("job_id"); p.add_argument("-o", "--out", default=OUT_DEFAULT)
    sub.add_parser("list")
    args = ap.parse_args()

    if args.cmd == "prep":
        return cmd_prep(args)
    s = session()
    if args.cmd in ("create", "revise"):
        if args.cmd == "revise" and not args.prompt:
            die("a revision needs a prompt: -p \"what to change\"")
        path = "/v1/jobs" if args.cmd == "create" else f"/v1/jobs/{args.job_id}/revisions"
        job_id = order(s, path, args.prompt, args.image, args.cmd, args.out)
        if not args.no_wait:
            print("waiting (usually 5-10 min; you can stop with Ctrl+C and fetch it later with `wait`)...")
            download(s, wait(s, job_id), args.out)
    elif args.cmd == "wait":
        download(s, wait(s, args.job_id), args.out)
    elif args.cmd == "status":
        job = call(s, "GET", f"/v1/jobs/{args.job_id}").json()
        print(json.dumps({k: v for k, v in job.items() if k != "files"}, indent=2, ensure_ascii=False))
    elif args.cmd == "list":
        for j in call(s, "GET", "/v1/jobs").json().get("jobs", []):
            print(j.get("job_id"), j.get("status"), time.strftime("%Y-%m-%d %H:%M", time.localtime(j.get("created_at", 0))))


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nstopped (a job that was already ordered keeps running on the server)")
