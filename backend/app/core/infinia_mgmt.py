"""
DDN Infinia 2.5 Management Plane Client (REST /redapi/v1 + SSH redcli).
Copied and isolated from the proven patterns in Object Store Validator.
Never shares tokens or config files with other demos.
"""
import json
import re
import warnings
from typing import Any, Dict, Optional, Tuple

import paramiko
import requests
from urllib3.exceptions import InsecureRequestWarning

from app.core.config import TOKEN_PATH, load_config

warnings.simplefilter("ignore", InsecureRequestWarning)

_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[a-zA-Z]")


def strip_ansi(text: str) -> str:
    """Remove ANSI terminal escape sequences from redcli output."""
    return _ANSI_RE.sub("", text or "").strip()


def load_token() -> Dict[str, Any]:
    if TOKEN_PATH.exists():
        try:
            with open(TOKEN_PATH, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            return {}
    return {}


def save_token(data: Dict[str, Any]) -> None:
    with open(TOKEN_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)


def get_mgmt_base() -> str:
    cfg = load_config()
    server = cfg.get("mgmt_server", "192.168.147.129")
    return f"https://{server}"


def mgmt_login(username: Optional[str] = None, password: Optional[str] = None) -> Dict[str, Any]:
    cfg = load_config()
    user = username or cfg.get("mgmt_user", "realm_admin")
    pwd = password if password is not None else cfg.get("mgmt_password", "")
    url = f"{get_mgmt_base()}/redapi/v1/auth_user"
    headers = {"User_id": user, "Password": pwd, "accept": "application/json"}
    r = requests.get(url, headers=headers, verify=False, timeout=15)
    if r.status_code != 200:
        raise RuntimeError(f"Infinia management login failed ({r.status_code}): {r.text[:200]}")
    token = r.json().get("data", {}).get("token")
    if not token:
        raise RuntimeError("No Bearer token returned by /redapi/v1/auth_user")
    data = {"token": token, "username": user, "server": cfg.get("mgmt_server")}
    save_token(data)
    return data


def _auth_headers(extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    token = load_token().get("token")
    if not token:
        token = mgmt_login().get("token")
    headers = {"accept": "application/json", "Authorization": f"Bearer {token}"}
    if extra:
        headers.update(extra)
    return headers


def mgmt_request(method: str, path: str, payload: Optional[Dict[str, Any]] = None, extra_headers: Optional[Dict[str, str]] = None) -> requests.Response:
    url = get_mgmt_base() + path
    headers = _auth_headers(extra_headers)
    if payload is not None:
        headers["Content-Type"] = "application/json"
    r = requests.request(method, url, headers=headers, json=payload, verify=False, timeout=30)
    if r.status_code == 401:
        # Refresh token once
        mgmt_login()
        headers = _auth_headers(extra_headers)
        if payload is not None:
            headers["Content-Type"] = "application/json"
        r = requests.request(method, url, headers=headers, json=payload, verify=False, timeout=30)
    return r


def get_first_cluster() -> Optional[str]:
    r = mgmt_request("GET", "/redapi/v1/clusters")
    if r.status_code == 200:
        data = r.json().get("data", {})
        if isinstance(data, dict) and data:
            return list(data.keys())[0]
        if isinstance(data, list) and data:
            first = data[0]
            return first.get("name", first) if isinstance(first, dict) else first
    return None


def ssh_exec(command: str, timeout: int = 30) -> Tuple[int, str, str]:
    """Run a command on the Infinia node via SSH, injecting --server for redcli."""
    cfg = load_config()
    host = cfg.get("ssh_host") or cfg.get("mgmt_server")
    user = cfg.get("ssh_user", "")
    pwd = cfg.get("ssh_password", "")
    port = int(cfg.get("ssh_port", 22))
    if not host or not user:
        raise RuntimeError("SSH host/user not configured for redcli operations.")

    if "redcli" in command:
        command = re.sub(
            r"\bredcli\s+(?!--server\b|--version\b|version\b)",
            f"redcli --server https://{host} ",
            command,
        )

    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    try:
        client.connect(
            hostname=host,
            port=port,
            username=user,
            password=pwd,
            timeout=timeout,
            look_for_keys=False,
            allow_agent=False,
        )
        _, stdout, stderr = client.exec_command(command, timeout=timeout)
        exit_code = stdout.channel.recv_exit_status()
        out_clean = strip_ansi(stdout.read().decode(errors="replace"))
        err_clean = strip_ansi(stderr.read().decode(errors="replace"))

        # Auto-refresh expired redcli JWT token once and retry transparently
        combined_low = (out_clean + " " + err_clean).lower()
        if (
            exit_code != 0
            and "redcli" in command
            and "user login" not in command
            and ("token expired" in combined_low or "authorization token" in combined_low or "please login" in combined_low)
        ):
            mgmt_user = cfg.get("mgmt_user", "realm_admin")
            mgmt_pass = cfg.get("mgmt_password", "")
            if mgmt_user and mgmt_pass:
                login_cmd = f"redcli --server https://{host} user login {mgmt_user} -p '{mgmt_pass}'"
                _, l_out, l_err = client.exec_command(login_cmd, timeout=15)
                l_rc = l_out.channel.recv_exit_status()
                _ = l_out.read(), l_err.read()
                if l_rc == 0:
                    _, stdout2, stderr2 = client.exec_command(command, timeout=timeout)
                    exit_code = stdout2.channel.recv_exit_status()
                    out_clean = strip_ansi(stdout2.read().decode(errors="replace"))
                    err_clean = strip_ansi(stderr2.read().decode(errors="replace"))

        return exit_code, out_clean, err_clean
    finally:
        client.close()


def redcli_user_add(username: str, tenant: str, password: str = "DDN@Infinia2025!") -> bool:
    cfg = load_config()
    mgmt_user = cfg.get("mgmt_user", "realm_admin")
    mgmt_pass = cfg.get("mgmt_password", "")
    cmd = f"redcli user login {mgmt_user} -p '{mgmt_pass}' ; redcli user add {username} -t {tenant} -p '{password}'"
    rc, out, err = ssh_exec(cmd)
    combined = (out + err).lower()
    return rc == 0 or "has been added" in combined or "already exists" in combined


def redcli_s3_access_add(username: str, tenant: str, expiry: str = "1y") -> Dict[str, str]:
    cfg = load_config()
    mgmt_user = cfg.get("mgmt_user", "realm_admin")
    mgmt_pass = cfg.get("mgmt_password", "")
    cmd = f"redcli user login {mgmt_user} -p '{mgmt_pass}' ; redcli s3 access add {username} -t {tenant} -e {expiry}"
    rc, out, err = ssh_exec(cmd)
    output = out + err

    def extract(label: str) -> str:
        m = re.search(rf"[│|]\s*{label}\s*[│|]\s*(\S+)\s*[│|]", output)
        return m.group(1) if m else ""

    s3_key = extract("S3_KEY")
    s3_secret = extract("S3_SECRET")
    if not s3_key or not s3_secret:
        raise RuntimeError(f"Could not parse S3 keys from redcli output (rc={rc}): {output[:300]}")
    return {"s3_key": s3_key, "s3_secret": s3_secret}


def redcli_service_create(svc_name: str, tenant: str, subtenant: str, admin_user: str) -> Tuple[bool, str]:
    cfg = load_config()
    mgmt_user = cfg.get("mgmt_user", "realm_admin")
    mgmt_pass = cfg.get("mgmt_password", "")
    vhost = f"s3.{tenant}.infinia.io"
    cmd = (
        f"redcli user login {mgmt_user} -p '{mgmt_pass}' ; "
        f"redcli service create {svc_name} -T file-and-object -P s3 "
        f"-t {tenant} -s {subtenant} -V {vhost} -A {admin_user}"
    )
    rc, out, err = ssh_exec(cmd)
    combined = strip_ansi((out + "\n" + err).strip())
    ok = rc == 0 or "added" in combined.lower() or "already exists" in combined.lower()
    # Keep a clean summary line for UI display
    lines = [ln.strip() for ln in combined.splitlines() if ln.strip()]
    summary = lines[-1] if lines else f"Service '{svc_name}' created (vhost: {vhost})"
    return ok, summary[:220]
