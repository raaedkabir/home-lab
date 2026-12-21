#!/usr/bin/env python3
"""Home lab cost: serve the spend of an AWS Budget as JSON, for Home Assistant.

The CDK app in the repo root creates the budget. It filters on the cost
allocation tag of the home lab, so its spend is the cost of the home lab this
month. A GET request to / returns the spend. AWS updates the spend of a budget
only a few times a day, so the service keeps each answer for CACHE_SECONDS.

Environment variables
  BUDGET_NAME      Name of the budget, for example home-lab                     (required)
  PORT             TCP port of the HTTP server                                      (8080)
  CACHE_SECONDS    Seconds to keep an answer before the service asks AWS again      (3600)
  LOG_LEVEL        DEBUG, INFO, WARNING, ...                                        (INFO)
  AWS credentials  Any standard source: AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY,
                   AWS_PROFILE, ~/.aws/credentials, ...

Usage
  home_lab_cost.py          Serve the spend until the process stops
  home_lab_cost.py --once   Print the spend one time. The exit code is 1 if AWS fails
"""

from __future__ import annotations

import argparse
import http.server
import json
import logging
import os
import signal
import sys
import time
from collections.abc import Callable

import boto3

log = logging.getLogger("budgets-home-lab-cost")


def parse_budget(budget: dict) -> dict:
    """Return the fields of a DescribeBudget budget that Home Assistant shows.

    An amount that AWS has not calculated yet, for example the forecast early in
    the month, is None.
    """
    spend = budget.get("CalculatedSpend", {})
    limit = budget.get("BudgetLimit")

    def amount(value: dict | None) -> float | None:
        return float(value["Amount"]) if value else None

    actual = spend.get("ActualSpend")
    updated = budget.get("LastUpdatedTime")
    return {
        "budget": budget["BudgetName"],
        "unit": (actual or limit or {}).get("Unit"),
        "actual": amount(actual),
        "forecast": amount(spend.get("ForecastedSpend")),
        "limit": amount(limit),
        "updated": updated.isoformat() if updated else None,
    }


class BudgetCost:
    """Get the spend of one budget from AWS, and keep it for `max_age` seconds."""

    def __init__(self, budgets, sts, name: str, max_age: float,
                 clock: Callable[[], float] = time.monotonic):
        self.budgets, self.sts, self.name, self.max_age, self.clock = budgets, sts, name, max_age, clock
        self._account: str | None = None
        self._value: dict | None = None
        self._fetched = 0.0

    def get(self) -> dict:
        if self._value is None or self.clock() - self._fetched >= self.max_age:
            # DescribeBudget needs the account ID. GetCallerIdentity needs no IAM permission
            if self._account is None:
                self._account = self.sts.get_caller_identity()["Account"]
            resp = self.budgets.describe_budget(AccountId=self._account, BudgetName=self.name)
            self._value = parse_budget(resp["Budget"])
            self._fetched = self.clock()
            log.info("Budget %s: %s %s this month", self.name, self._value["actual"], self._value["unit"])
        return self._value


def make_handler(cost: BudgetCost) -> type[http.server.BaseHTTPRequestHandler]:
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path.split("?")[0] != "/":
                return self.send_json(404, {"error": "Not found. Request /"})
            try:
                body = cost.get()
            except Exception as exc:
                log.error("Cannot get the budget: %s", exc, exc_info=log.isEnabledFor(logging.DEBUG))
                return self.send_json(502, {"error": "AWS request failed. See the log of the service"})
            self.send_json(200, body)

        def send_json(self, status: int, body: dict):
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, fmt, *args):
            log.debug("%s %s", self.address_string(), fmt % args)

    return Handler


def main() -> int:
    parser = argparse.ArgumentParser(description="Serve the spend of an AWS Budget as JSON.")
    parser.add_argument("--once", action="store_true",
                        help="print the spend one time and exit (non-zero on failure)")
    args = parser.parse_args()

    logging.basicConfig(
        level=os.environ.get("LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s %(message)s",
    )
    # In a container, the script is PID 1, and Linux ignores SIGTERM for PID 1 if no handler catches it.
    # This handler lets `docker stop` stop the script.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))

    name = os.environ.get("BUDGET_NAME", "").strip()
    if not name:
        log.error("BUDGET_NAME must be set")
        return 2
    port = int(os.environ.get("PORT", "8080"))
    max_age = int(os.environ.get("CACHE_SECONDS", "3600"))

    # The Budgets API is in us-east-1
    cost = BudgetCost(boto3.client("budgets", region_name="us-east-1"),
                      boto3.client("sts", region_name="us-east-1"), name, max_age)

    if args.once:
        try:
            print(json.dumps(cost.get(), indent=2))
        except Exception as exc:
            log.error("Cannot get the budget: %s", exc, exc_info=log.isEnabledFor(logging.DEBUG))
            return 1
        return 0

    server = http.server.HTTPServer(("", port), make_handler(cost))
    log.info("Serving the spend of budget %s on port %d. AWS is asked at most every %ds",
             name, port, max_age)
    server.serve_forever()
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
