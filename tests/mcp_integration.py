"""Opt-in smoke test. Creates a new project on a disposable local Overleaf CE server.
Requires Python 3 and requests. No production credentials or existing projects are used.
"""
import base64
import os
import re
import secrets
import time

import requests

ORIGIN = "http://127.0.0.1:18088"
ACCEPT = "application/json, text/event-stream"


def b64(data):
    return base64.b64encode(data).decode("ascii")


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
    assert len(available) == 20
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
    project = web.post(ORIGIN + "/project/new", json={
        "projectName": "MCP smoke " + secrets.token_hex(4), "template": "blank",
    }, timeout=15).json()["project_id"]
    csrf("/project/" + project)
    url = f"{ORIGIN}/project/{project}/mcp/tokens"
    assert web.post(url, headers={"X-Csrf-Token": None}, json={"name": "no CSRF"}, timeout=10).status_code == 403
    created = web.post(url, json={"name": "integration test"}, timeout=10)
    created.raise_for_status()
    cred = created.json()
    try:
        assert cred["token"] not in web.get(url, timeout=10).text
        exercise(web, project, cred["token"])
    finally:
        web.delete(url + "/" + cred["id"], timeout=10).raise_for_status()
        response = web.post(f"{ORIGIN}/mcp/{project}", json={},
                            headers={"Authorization": "Bearer " + cred["token"]}, timeout=10)
        assert response.status_code == 401
        print("OK  revoked token rejected")


if __name__ == "__main__":
    main()
