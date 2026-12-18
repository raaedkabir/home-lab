"""Tests for r53_ddns.py. They use the Route 53 mock of moto, and a local server in place of the IP lookup sites."""

import http.server
import importlib.util
import os
import signal
import subprocess
import sys
import threading
import time
import urllib.error
from pathlib import Path

import boto3
import pytest
from moto import mock_aws
from moto.server import ThreadedMotoServer

SCRIPT = Path(__file__).resolve().parents[1] / "r53_ddns.py"
_spec = importlib.util.spec_from_file_location("r53_ddns", SCRIPT)
r53_ddns = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(r53_ddns)

ZONE = "nas.example.com"
LAN_IP = "192.168.1.20"
DEAD_URL = "http://127.0.0.1:1/raw"  # Nothing listens on port 1, so the connection fails at once


@pytest.fixture(autouse=True)
def fake_aws_credentials(monkeypatch):
    for key, value in {"AWS_ACCESS_KEY_ID": "testing", "AWS_SECRET_ACCESS_KEY": "testing",
                       "AWS_DEFAULT_REGION": "us-east-1"}.items():
        monkeypatch.setenv(key, value)
    monkeypatch.delenv("AWS_PROFILE", raising=False)


# ---------- Local server in place of the IP lookup sites ----------
class FakeIP(http.server.BaseHTTPRequestHandler):
    body, status = "8.8.8.8\n", 200

    def do_GET(self):
        self.send_response(FakeIP.status)
        self.send_header("Content-Type", "text/plain")
        self.end_headers()
        self.wfile.write(FakeIP.body.encode())

    def log_message(self, *args):
        pass


@pytest.fixture(scope="module")
def ip_url():
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeIP)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}/raw"
    server.shutdown()


@pytest.fixture
def ip_says():
    def set_body(body, status=200):
        FakeIP.body, FakeIP.status = body, status
    yield set_body
    set_body("8.8.8.8\n")


# ---------- Helpers ----------
def rr(name, value, rtype="A", ttl=300):
    return {"Action": "CREATE", "ResourceRecordSet": {
        "Name": name, "Type": rtype, "TTL": ttl, "ResourceRecords": [{"Value": value}]}}


def zone_records(r53, zone_id):
    """Return the records in the zone as {(normalized name, type): (sorted values or 'ALIAS', TTL)}."""
    out = {}
    for page in r53.get_paginator("list_resource_record_sets").paginate(HostedZoneId=zone_id):
        for s in page["ResourceRecordSets"]:
            values = "ALIAS" if "AliasTarget" in s else sorted(r["Value"] for r in s["ResourceRecords"])
            out[(r53_ddns.norm(s["Name"]), s["Type"])] = (values, s.get("TTL"))
    return out


def build_zone(r53):
    """Create the zone as the CDK stack leaves it (no apex A record yet), and add two records for edge cases."""
    zone_id = r53.create_hosted_zone(Name=ZONE, CallerReference=str(time.time()))["HostedZone"]["Id"]
    zone_id = zone_id.split("/")[-1]
    r53.change_resource_record_sets(HostedZoneId=zone_id, ChangeBatch={"Changes": [
        rr(f"*.{ZONE}", LAN_IP),
        rr(f"_dmarc.{ZONE}", '"v=DMARC1; p=none;"', rtype="TXT"),
        rr(f"abc._domainkey.{ZONE}", "abc.dkim.amazonses.com", rtype="CNAME"),
        rr(f"short-ttl.{ZONE}", "8.8.8.8", ttl=60),
        {"Action": "CREATE", "ResourceRecordSet": {
            "Name": f"alias.{ZONE}", "Type": "A",
            "AliasTarget": {"HostedZoneId": zone_id, "DNSName": f"short-ttl.{ZONE}",
                            "EvaluateTargetHealth": False}}},
    ]})
    return zone_id


@pytest.fixture
def zone():
    with mock_aws():
        r53 = boto3.client("route53")
        yield r53, build_zone(r53)


# ---------- Unit tests ----------
def test_norm():
    assert r53_ddns.norm("NAS.Example.com") == "nas.example.com."
    assert r53_ddns.norm("nas.example.com.") == "nas.example.com."
    assert r53_ddns.norm("\\052.nas.example.com.") == "*.nas.example.com."


def test_public_ipv4(ip_url, ip_says):
    ip_says("8.8.8.8\n")
    assert r53_ddns.public_ipv4(ip_url) == "8.8.8.8"


@pytest.mark.parametrize("body, message", [
    ("<html><body>Captive portal</body></html>", "not an IP address"),
    ("", "not an IP address"),
    ("192.168.1.10", "not a public IPv4"),
    ("100.64.1.1", "not a public IPv4"),            # Carrier-grade NAT range
    ("2001:4860:4860::8888", "not a public IPv4"),  # An A record cannot hold an IPv6 address
])
def test_public_ipv4_rejects_non_public_answers(ip_url, ip_says, body, message):
    ip_says(body)
    with pytest.raises(ValueError, match=message):
        r53_ddns.public_ipv4(ip_url)


def test_public_ipv4_rate_limited(ip_url, ip_says):
    ip_says("slow down", status=429)
    with pytest.raises(urllib.error.HTTPError):
        r53_ddns.public_ipv4(ip_url)


def test_tries_the_next_url_if_one_fails(ip_url, ip_says, caplog):
    caplog.set_level("WARNING")
    ip_says("8.8.8.8\n")
    assert r53_ddns.first_public_ipv4([DEAD_URL, ip_url]) == "8.8.8.8"
    assert f"{DEAD_URL} failed" in caplog.text


def test_raises_the_last_error_if_every_url_fails(ip_url, ip_says):
    ip_says("<html>oops</html>")
    with pytest.raises(ValueError, match="not an IP address"):
        r53_ddns.first_public_ipv4([DEAD_URL, ip_url])


# ---------- sync() against the Route 53 mock ----------
def test_creates_apex_and_leaves_everything_else_alone(zone):
    r53, zone_id = zone
    before = zone_records(r53, zone_id)
    assert r53_ddns.sync(r53, zone_id, [ZONE], "8.8.8.8", 300) == 1

    after = zone_records(r53, zone_id)
    assert after.pop((f"{ZONE}.", "A")) == (["8.8.8.8"], 300)
    assert after == before  # The wildcard LAN record, DMARC, DKIM, SOA and NS do not change
    assert r53_ddns.sync(r53, zone_id, [ZONE], "8.8.8.8", 300) == 0  # No more changes


def test_follows_an_ip_change(zone):
    r53, zone_id = zone
    r53_ddns.sync(r53, zone_id, [ZONE], "8.8.8.8", 300)
    assert r53_ddns.sync(r53, zone_id, [ZONE], "9.9.9.9", 300) == 1
    assert zone_records(r53, zone_id)[(f"{ZONE}.", "A")] == (["9.9.9.9"], 300)
    assert zone_records(r53, zone_id)[(f"*.{ZONE}.", "A")] == ([LAN_IP], 300)


def test_fixes_ttl_drift_and_ignores_name_case(zone):
    r53, zone_id = zone
    assert r53_ddns.sync(r53, zone_id, ["Short-TTL.NAS.example.com."], "8.8.8.8", 300) == 1
    assert zone_records(r53, zone_id)[(f"short-ttl.{ZONE}.", "A")] == (["8.8.8.8"], 300)


def test_skips_alias_records(zone, caplog):
    r53, zone_id = zone
    caplog.set_level("WARNING")
    assert r53_ddns.sync(r53, zone_id, [f"alias.{ZONE}"], "8.8.8.8", 300) == 0
    assert zone_records(r53, zone_id)[(f"alias.{ZONE}.", "A")][0] == "ALIAS"
    assert "alias record" in caplog.text


def test_dry_run_changes_nothing(zone):
    r53, zone_id = zone
    before = zone_records(r53, zone_id)
    assert r53_ddns.sync(r53, zone_id, [ZONE], "8.8.8.8", 300, dry_run=True) == 1
    assert zone_records(r53, zone_id) == before


def test_matches_route53s_escaped_wildcard():
    """The real Route 53 returns '*' as '\\052'. The lookup must find the record."""
    class FakeR53:
        def list_resource_record_sets(self, **kwargs):
            return {"ResourceRecordSets": [
                {"Name": f"{ZONE}.", "Type": "A", "TTL": 300, "ResourceRecords": [{"Value": "8.8.8.8"}]},
                {"Name": f"\\052.{ZONE}.", "Type": "A", "TTL": 300, "ResourceRecords": [{"Value": LAN_IP}]},
            ]}
    found = r53_ddns.find_a_record(FakeR53(), "Z1", f"*.{ZONE}")
    assert found["ResourceRecords"] == [{"Value": LAN_IP}]


# ---------- End to end: the script runs as its own process, as in the container ----------
@pytest.fixture
def moto_server():
    server = ThreadedMotoServer(ip_address="127.0.0.1", port=0)
    server.start()
    host, port = server.get_host_and_port()
    endpoint = f"http://{host}:{port}"
    r53 = boto3.client("route53", endpoint_url=endpoint)
    yield endpoint, r53, build_zone(r53)
    server.stop()


def script_env(endpoint, zone_id, ip_url, **extra):
    env = {k: v for k, v in os.environ.items() if not k.startswith("AWS_")}
    env.update(AWS_ENDPOINT_URL=endpoint, AWS_ACCESS_KEY_ID="testing", AWS_SECRET_ACCESS_KEY="testing",
               HOSTED_ZONE_ID=f"/hostedzone/{zone_id}", RECORD_NAMES=f" {ZONE} ", IP_URL=ip_url, **extra)
    return env


def run_once(env):
    return subprocess.run([sys.executable, str(SCRIPT), "--once"], env=env,
                          capture_output=True, text=True, timeout=60)


def test_once_mode(moto_server, ip_url, ip_says):
    endpoint, r53, zone_id = moto_server
    env = script_env(endpoint, zone_id, f"{DEAD_URL}, {ip_url}")  # The first URL fails, so the second answers

    first = run_once(env)
    assert first.returncode == 0, first.stderr
    assert "Public IP is 8.8.8.8" in first.stderr and "Submitted 1 change(s)" in first.stderr
    assert zone_records(r53, zone_id)[(f"{ZONE}.", "A")] == (["8.8.8.8"], 300)

    unchanged = run_once(env)
    assert unchanged.returncode == 0 and "Submitted" not in unchanged.stderr

    ip_says("<html>oops</html>")
    broken = run_once(env)
    assert broken.returncode == 1 and "Check failed" in broken.stderr
    assert zone_records(r53, zone_id)[(f"{ZONE}.", "A")] == (["8.8.8.8"], 300)


def test_missing_config_exits_2():
    env = {k: v for k, v in os.environ.items() if k not in ("HOSTED_ZONE_ID", "RECORD_NAMES")}
    result = run_once(env)
    assert result.returncode == 2 and "must both be set" in result.stderr


def test_loop_mode_enforces_floor_and_stops_on_sigterm(moto_server, ip_url):
    endpoint, _, zone_id = moto_server
    proc = subprocess.Popen([sys.executable, str(SCRIPT)], stderr=subprocess.PIPE, text=True,
                            env=script_env(endpoint, zone_id, ip_url, CHECK_INTERVAL="5"))
    lines, deadline = [], time.time() + 30
    while time.time() < deadline and not any("Submitted" in line for line in lines):
        lines.append(proc.stderr.readline())
    assert any("below the 60s minimum" in line for line in lines), lines
    assert any("Submitted 1 change(s)" in line for line in lines), lines
    proc.send_signal(signal.SIGTERM)  # `docker stop` sends SIGTERM
    assert proc.wait(timeout=5) == 0
