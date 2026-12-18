#!/usr/bin/env python3
"""Route 53 dynamic DNS: keep A records on the public IPv4 address of this network.

Every CHECK_INTERVAL seconds, the updater gets the public address from
myexternalip.com. If that site fails, it tries icanhazip.com, then ipify.org.
It compares the address with each record in Route 53, and it UPSERTs the
records that are wrong or missing, all in one change batch. Route 53 is the
source of truth, so the updater needs no local state file, and a restart or a
manual edit is safe.

Environment variables
  HOSTED_ZONE_ID   ID of the hosted zone, for example Z0123456789ABCDEFGHIJ  (required)
  RECORD_NAMES     Names, separated by commas, for example
                   nas.example.com,vpn.example.com                           (required)
  TTL              TTL of the records, in seconds                                 (300)
  CHECK_INTERVAL   Seconds between checks. The minimum is 60                      (300)
  IP_URL           URLs, separated by commas, that return only the public IPv4
                   address. The updater tries them in order
                         (https://ipv4.myexternalip.com/raw,https://ipv4.icanhazip.com,
                                                                 https://api.ipify.org)
  LOG_LEVEL        DEBUG, INFO, WARNING, ...                                     (INFO)
  AWS credentials  Any standard source: AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY,
                   AWS_PROFILE, ~/.aws/credentials, ...

Usage
  r53_ddns.py              Check again and again, until the process stops
  r53_ddns.py --once       Check one time. The exit code is 1 if the check fails (for cron)
  r53_ddns.py --dry-run    Log the changes, but do not make them
"""

from __future__ import annotations

import argparse
import ipaddress
import logging
import os
import signal
import sys
import time
import urllib.request

import boto3

log = logging.getLogger("r53-ddns")

# These hosts answer only on IPv4, which A records need
DEFAULT_IP_URLS = (
    "https://ipv4.myexternalip.com/raw",
    "https://ipv4.icanhazip.com",
    "https://api.ipify.org",
)
MIN_INTERVAL = 60  # myexternalip.com allows 30 requests a minute. One check a minute is sufficient


def norm(name: str) -> str:
    """Return the key that compares record names: lowercase, a final dot, and a literal '*'.

    Route 53 returns a wildcard label as '\\052', so both forms give the same key.
    """
    return name.strip().replace("\\052", "*").lower().rstrip(".") + "."


def public_ipv4(url: str) -> str:
    """Get the public IPv4 address of this network. Raise ValueError for any other answer."""
    req = urllib.request.Request(url, headers={"User-Agent": "route53-ddns"})
    with urllib.request.urlopen(req, timeout=15) as resp:
        body = resp.read(64).decode("ascii", "replace").strip()
    try:
        ip = ipaddress.ip_address(body)
    except ValueError:
        raise ValueError(f"{url} returned {body[:40]!r}, not an IP address") from None
    if ip.version != 4 or not ip.is_global:
        raise ValueError(f"{url} returned {ip}, which is not a public IPv4 address")
    return str(ip)


def first_public_ipv4(urls: list[str]) -> str:
    """Return the answer of public_ipv4() for the first URL in `urls` that gives one.

    Raise the error of the last URL if every URL fails.
    """
    for url in urls[:-1]:
        try:
            return public_ipv4(url)
        except Exception as exc:
            log.warning("%s failed: %s. Trying the next URL", url, exc)
    return public_ipv4(urls[-1])


def find_a_record(r53, zone_id: str, name: str) -> dict | None:
    """Return the A record set with the name `name`, or None if there is no such record set."""
    # The results start at `name` in the sort order of Route 53. Read a short page, not
    # only the first item, so that the sort position of '*' (stored as \052) does not matter.
    resp = r53.list_resource_record_sets(
        HostedZoneId=zone_id, StartRecordName=name, StartRecordType="A", MaxItems="20"
    )
    for rrset in resp["ResourceRecordSets"]:
        if norm(rrset["Name"]) == norm(name) and rrset["Type"] == "A":
            return rrset
    return None


def sync(r53, zone_id: str, names: list[str], ip: str, ttl: int, dry_run: bool = False) -> int:
    """UPSERT each record in `names` that does not have exactly the value `ip` and the TTL `ttl`.

    Return the number of records that changed (or that would change, in a dry run).
    """
    changes = []
    for name in names:
        name = name.strip().lower().rstrip(".")
        rrset = find_a_record(r53, zone_id, name)
        if rrset and "AliasTarget" in rrset:
            log.warning("%s is an alias record; leaving it alone", name)
            continue
        current = sorted(r["Value"] for r in rrset["ResourceRecords"]) if rrset else []
        if current == [ip] and rrset.get("TTL") == ttl:
            continue
        was = f"{', '.join(current)} (TTL {rrset.get('TTL')})" if rrset else "no A record"
        log.info("%s: %s -> %s (TTL %d)", name, was, ip, ttl)
        changes.append({
            "Action": "UPSERT",
            "ResourceRecordSet": {
                "Name": name,
                "Type": "A",
                "TTL": ttl,
                "ResourceRecords": [{"Value": ip}],
            },
        })

    if changes and dry_run:
        log.info("Dry run: %d change(s) not submitted", len(changes))
    elif changes:
        resp = r53.change_resource_record_sets(
            HostedZoneId=zone_id,
            ChangeBatch={"Comment": f"route53-ddns: {ip}", "Changes": changes},
        )
        log.info("Submitted %d change(s) as %s", len(changes), resp["ChangeInfo"]["Id"])
    return len(changes)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Keep Route 53 A records pointed at this network's public IPv4 address."
    )
    parser.add_argument("--once", action="store_true",
                        help="run a single check and exit (non-zero on failure)")
    parser.add_argument("--dry-run", action="store_true",
                        help="log what would change without changing anything")
    args = parser.parse_args()

    logging.basicConfig(
        level=os.environ.get("LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s %(message)s",
    )
    # In a container, the script is PID 1, and Linux ignores SIGTERM for PID 1 if no handler catches it.
    # This handler lets `docker stop` stop the script.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))

    zone_id = os.environ.get("HOSTED_ZONE_ID", "").strip().split("/")[-1]
    names = [n.strip().lower().rstrip(".")
             for n in os.environ.get("RECORD_NAMES", "").split(",") if n.strip()]
    if not zone_id or not names:
        log.error("HOSTED_ZONE_ID and RECORD_NAMES must both be set")
        return 2
    ttl = int(os.environ.get("TTL", "300"))
    interval = int(os.environ.get("CHECK_INTERVAL", "300"))
    if interval < MIN_INTERVAL:
        log.warning("CHECK_INTERVAL %ds is below the %ds minimum; using %ds",
                    interval, MIN_INTERVAL, MIN_INTERVAL)
        interval = MIN_INTERVAL
    ip_urls = [u.strip() for u in os.environ.get("IP_URL", "").split(",")
               if u.strip()] or list(DEFAULT_IP_URLS)

    # Route 53 is a global service. Its API is in us-east-1.
    r53 = boto3.client("route53", region_name="us-east-1")
    if not args.once:
        log.info("Keeping %s in zone %s current, checking every %ds",
                 ", ".join(names), zone_id, interval)

    last_ip = None
    while True:
        ok = True
        try:
            ip = first_public_ipv4(ip_urls)
            if ip != last_ip:
                log.info("Public IP is %s", ip)
                last_ip = ip
            sync(r53, zone_id, names, ip, ttl, args.dry_run)
        except Exception as exc:  # Do not stop the loop. The next check tries again
            log.error("Check failed: %s", exc, exc_info=log.isEnabledFor(logging.DEBUG))
            ok = False
        if args.once:
            return 0 if ok else 1
        time.sleep(interval)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
