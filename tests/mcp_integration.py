"""Opt-in smoke test. Creates two projects on a disposable local Overleaf CE server.
Requires Python 3 and requests. No production credentials or existing projects are used.
"""
import base64
import os
import re
import secrets
import time
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import requests

ORIGIN = "http://127.0.0.1:18088"
ACCEPT = "application/json, text/event-stream"


def b64(data):
    return base64.b64encode(data).decode("ascii")


def new_project(web):
    response = web.post(ORIGIN + "/project/new", json={
        "projectName": "MCP smoke " + secrets.token_hex(4), "template": "blank",
    }, timeout=15)
    response.raise_for_status()
    return response.json()["project_id"]


def exercise_expiry(web, project, url, cred):
    def lifetime(row):
        return (datetime.fromisoformat(row["expiresAt"].replace("Z", "+00:00"))
                - datetime.fromisoformat(row["createdAt"].replace("Z", "+00:00")))

    def ping(token):
        return web.post(f"{ORIGIN}/mcp/{project}", timeout=10,
                        json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
                        headers={"Authorization": "Bearer " + token}).status_code

    assert lifetime(cred) == timedelta(days=90)
    route = url + "/" + cred["id"]
    for invalid in ({"expiresInDays": 0}, {"expiresInDays": 1.5},
                    {"expiresAt": "2099-02-30T00:00:00.000Z"},
                    {"expiresAt": "2000-01-01T00:00:00.000Z"},
                    {"expiresInDays": 1, "expiresAt": None}):
        assert web.post(url, json={"name": "invalid", **invalid}, timeout=10).status_code == 400
        assert web.patch(route, json=invalid, timeout=10).status_code == 400
    assert web.patch(route, json={}, timeout=10).status_code == 400
    assert web.patch(route, headers={"X-Csrf-Token": None},
                     json={"expiresAt": None}, timeout=10).status_code == 403
    other = new_project(web)
    other_route = f"{ORIGIN}/project/{other}/mcp/tokens/{cred['id']}"
    assert web.patch(other_route, json={"expiresAt": None}, timeout=10).status_code == 404

    # Keep using this original credential for all tools and the revocation test.
    renewed = web.patch(route, json={"expiresInDays": 2}, timeout=10)
    renewed.raise_for_status()
    assert timedelta(days=2) <= lifetime(renewed.json()) < timedelta(days=3)
    assert ping(cred["token"]) == 200
    changed = web.patch(route, json={"expiresAt": None}, timeout=10)
    changed.raise_for_status()
    permanent = {key: cred[key] for key in ("id", "name", "createdAt")}
    permanent["expiresAt"] = None
    assert changed.json() == permanent
    assert permanent in web.get(url, timeout=10).json()["tokens"]
    assert ping(cred["token"]) == 200

    issued = web.post(url, json={"name": "short", "expiresInDays": 7}, timeout=10)
    issued.raise_for_status()
    short = issued.json()
    short_route = url + "/" + short["id"]
    try:
        assert lifetime(short) == timedelta(days=7)
        deadline = datetime.now(timezone.utc) + timedelta(seconds=3)
        stamp = deadline.isoformat(timespec="milliseconds").replace("+00:00", "Z")
        updated = web.patch(short_route, json={"expiresAt": stamp}, timeout=10)
        updated.raise_for_status()
        assert updated.json()["expiresAt"] == stamp and short["token"] not in updated.text
        assert ping(short["token"]) == 200
        time.sleep(max(0, (deadline - datetime.now(timezone.utc)).total_seconds()) + 0.2)
        assert ping(short["token"]) == 401
        assert web.patch(short_route, json={"expiresInDays": 1}, timeout=10).status_code == 404
        assert short["id"] not in {t["id"] for t in web.get(url, timeout=10).json()["tokens"]}
    finally:
        web.delete(short_route, timeout=10).raise_for_status()
    print("OK  token lifetimes, expiry, project scope, CSRF and credential continuity")


def exercise(web, project, token):
    endpoint = f"{ORIGIN}/mcp/{project}"
    client = requests.Session()
    client.trust_env = False
    client.headers.update({"Accept": ACCEPT, "Authorization": "Bearer " + token})
    used = set()

    def post(message, **kwargs):
        return client.post(endpoint, json=message, timeout=45, **kwargs)

    def rpc(method, **params):
        res = post({"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
        res.raise_for_status()
        result = res.json()
        assert "error" not in result, result.get("error")
        return result["result"]

    def call(action, reject=False, **args):
        name = "project_" + action
        result = rpc("tools/call", name=name, arguments=args)
        assert bool(result.get("isError")) == reject, (name, str(result)[:250])
        if not reject:
            used.add(name)
        return result.get("structuredContent", result["content"])

    def compile_doc():
        job = call("compile_pdf")
        deadline = time.monotonic() + 120
        while job["status"] == "running" and time.monotonic() < deadline:
            time.sleep(job["pollAfterMs"] / 1000)
            job = call("get_compile_status", jobId=job["jobId"])
        assert job["status"] == "completed", job
        log = call("get_compile_log", jobId=job["jobId"])
        assert log["log"]["text"], log.get("logError")
        return log

    assert post({}, headers={"Origin": "https://example.org"}).status_code == 403
    assert post({}, headers={"Authorization": ""}).status_code == 401
    assert client.get(endpoint, timeout=5).status_code == 405
    assert client.post(f"{ORIGIN}/mcp/{'0' * 24}", json={}, timeout=5).status_code == 401
    initial = rpc("initialize", protocolVersion="2025-11-25", capabilities={},
                  clientInfo={"name": "overleaf-test", "version": "1.0"})
    client.headers["MCP-Protocol-Version"] = initial["protocolVersion"]
    assert post({"jsonrpc": "2.0", "method": "notifications/initialized"}).status_code == 202
    available = {item["name"] for item in rpc("tools/list")["tools"]}
    assert len(available) == 21
    orig = call("list_files")
    assert orig["mainFile"] == "main.tex" and len(orig["files"]) == 1
    call("read_file", path="../main.tex", reject=True)
    call("delete_file", path="main.tex", expectedFileId=orig["rootDocId"], reject=True)
    folder = call("create_folder", path="draft")
    fid = folder["folderId"]
    call("rename_folder", path="draft", newName="assets", expectedFolderId=fid)
    tex = r"\documentclass{article}\begin{document}MCP test\end{document}"
    doc = call("create_file", path="check.tex", content="first")
    did = doc["documentId"]
    call("rename_file", path="check.tex", newName="trial.tex", expectedFileId=did)
    info = call("read_file", path="trial.tex")
    write = dict(path="trial.tex", expectedDocumentId=did, expectedVersion=info["version"])
    call("write_file", **write, content=tex)
    call("write_file", **write, content="stale", reject=True)
    assert call("read_file", path="trial.tex")["content"] == tex
    call("set_main_file", path="trial.tex", expectedDocumentId=did)
    assert call("list_files")["mainFile"] == "trial.tex"
    print("OK  auth, discovery, text edits, path/ID/version checks, root document")
    built = compile_doc()
    assert built["compileStatus"] == "success"
    pdf = web.get(ORIGIN + built["pdfUrl"], timeout=15).content
    assert pdf.startswith(b"%PDF")
    job_id = built["jobId"]
    first = call("download_pdf", jobId=job_id, maxBytes=257)
    last = call("download_pdf", jobId=job_id, offset=first["nextOffset"], maxBytes=len(pdf))
    assert first["offset"] == 0 and first["nextOffset"] == last["offset"] == 257
    assert not first["eof"] and last["eof"] and last["nextOffset"] == len(pdf)
    path = f"/mcp/{project}/builds/{job_id}/output.pdf"
    assert built["downloadPath"] == path
    for part in (first, last):
        assert part["jobId"] == job_id and part["downloadPath"] == path
        assert part["fileName"] == "output.pdf" and part["mimeType"] == "application/pdf"
        assert part["sizeBytes"] == len(pdf)
    assert b"".join(base64.b64decode(p["contentBase64"], validate=True) for p in (first, last)) == pdf
    call("download_pdf", jobId=str(uuid4()), reject=True)
    call("download_pdf", jobId=job_id, offset=len(pdf) + 1, reject=True)
    url = ORIGIN + path
    assert web.get(url, timeout=10, allow_redirects=False).status_code == 401
    assert client.get(url, headers={"Authorization": None}, timeout=10, allow_redirects=False).status_code == 401
    tokens = f"{ORIGIN}/project/{project}/mcp/tokens"
    second = web.post(tokens, json={"name": "PDF isolation test"}, timeout=10).json()
    try:
        different = {"Authorization": "Bearer " + second["token"]}
        assert client.get(url, headers=different, timeout=10).status_code == 404
    finally:
        web.delete(tokens + "/" + second["id"], timeout=10).raise_for_status()
    direct = client.get(url, headers={"Accept": "application/pdf"}, timeout=15, allow_redirects=False)
    assert direct.status_code == 200 and direct.content == pdf
    assert direct.headers["Content-Type"].split(";")[0] == "application/pdf"
    print("OK  compiled PDF byte-for-byte via MCP chunks and authenticated HTTP download")
    call("upload_file", path="assets/compiled.pdf", contentBase64=b64(pdf))
    resource = call("load_file", path="assets/compiled.pdf")[0]["resource"]
    assert resource["mimeType"] == "application/pdf" and resource["blob"] == b64(pdf)
    png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    call("upload_file", path="assets/pixel.png", contentBase64=png)
    assert call("load_file", path="assets/pixel.png")[0]["data"] == png
    data = secrets.token_bytes(1024 * 1024 + 39)
    path = "assets/bytes.bin"
    upload = call("begin_upload", path=path, sizeBytes=len(data))
    uid = upload["uploadId"]
    call("complete_upload", uploadId=uid, reject=True)
    chunk = upload["chunkSizeBytes"]
    for offset in range(0, len(data), chunk):
        call("upload_chunk", uploadId=uid, offset=offset, contentBase64=b64(data[offset:offset + chunk]))
    call("complete_upload", uploadId=uid)
    call("load_file", path=path, reject=True)
    part = call("download_file", path=path, maxBytes=chunk)
    tail = call("download_file", path=path, expectedFileId=part["fileId"],
                expectedRevision=part["revision"], offset=part["nextOffset"])
    assert tail["eof"] and base64.b64decode(part["contentBase64"]) + base64.b64decode(tail["contentBase64"]) == data
    cancel = call("begin_upload", path="cancel.bin", sizeBytes=10)
    call("cancel_upload", uploadId=cancel["uploadId"])
    call("complete_upload", uploadId=cancel["uploadId"], reject=True)
    print("OK  PDF build and log, PNG/PDF embedding, multipart upload/download, cancellation")
    version = call("read_file", path="trial.tex")["version"]
    call("write_file", path="trial.tex", expectedDocumentId=did, expectedVersion=version,
         content=tex.replace("MCP test", r"\undefinedtestcommand"))
    time.sleep(1.2)
    failure = compile_doc()
    assert "Undefined control sequence" in failure["log"]["text"]
    assert any(x["severity"] == "error" for x in failure["diagnostics"])
    call("set_main_file", path="main.tex", expectedDocumentId=orig["rootDocId"])
    call("delete_file", path="trial.tex", expectedFileId=orig["rootDocId"], reject=True)
    call("delete_file", path="trial.tex", expectedFileId=did)
    call("delete_folder", path="assets", expectedFolderId=fid, reject=True)
    call("delete_folder", path="assets", expectedFolderId=fid, recursive=True)
    assert call("list_files") == orig
    assert available == used, available - used
    print(f"OK  compile diagnostics, deletion guards, all {len(used)} tools exercised")


def main():
    if not __debug__:
        raise RuntimeError("The test requires assertions")
    web = requests.Session()
    web.trust_env = False

    def csrf(route):
        page = web.get(ORIGIN + route, timeout=10)
        page.raise_for_status()
        web.headers["X-Csrf-Token"] = re.search(r'name="ol-csrfToken" content="([^"]+)"', page.text)[1]

    csrf("/login")
    web.headers["Accept"] = "application/json"
    web.post(ORIGIN + "/login", json={
        "email": os.environ["OVERLEAF_TEST_EMAIL"],
        "password": os.environ["OVERLEAF_TEST_PASSWORD"],
    }, timeout=10).raise_for_status()
    csrf("/project")
    project = new_project(web)
    csrf("/project/" + project)
    url = f"{ORIGIN}/project/{project}/mcp/tokens"
    assert web.post(url, headers={"X-Csrf-Token": None}, json={"name": "no CSRF"}, timeout=10).status_code == 403
    created = web.post(url, json={"name": "integration test"}, timeout=10)
    created.raise_for_status()
    cred = created.json()
    try:
        assert cred["token"] not in web.get(url, timeout=10).text
        exercise_expiry(web, project, url, cred)
        exercise(web, project, cred["token"])
    finally:
        web.delete(url + "/" + cred["id"], timeout=10).raise_for_status()
        response = web.post(f"{ORIGIN}/mcp/{project}", json={},
                            headers={"Authorization": "Bearer " + cred["token"]}, timeout=10)
        assert response.status_code == 401
        print("OK  revoked token rejected")


if __name__ == "__main__":
    main()
