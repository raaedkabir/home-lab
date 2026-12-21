"""Tests for home_lab_cost.py. botocore's Stubber answers in place of AWS."""

import datetime
import http.server
import importlib.util
import json
import os
import subprocess
import sys
import threading
import urllib.error
import urllib.request
from pathlib import Path

import boto3
import pytest
from botocore.stub import Stubber

SCRIPT = Path(__file__).resolve().parents[1] / "home_lab_cost.py"
_spec = importlib.util.spec_from_file_location("home_lab_cost", SCRIPT)
home_lab_cost = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(home_lab_cost)

ACCOUNT = "123456789012"
NAME = "home-lab"
UPDATED = datetime.datetime(2026, 12, 18, 16, 7, 34, tzinfo=datetime.timezone.utc)


@pytest.fixture(autouse=True)
def fake_aws_credentials(monkeypatch):
    for key, value in {"AWS_ACCESS_KEY_ID": "testing", "AWS_SECRET_ACCESS_KEY": "testing",
                       "AWS_DEFAULT_REGION": "us-east-1"}.items():
        monkeypatch.setenv(key, value)
    monkeypatch.delenv("AWS_PROFILE", raising=False)


def budget(actual="1.234", forecast="2.5"):
    spend = {"ActualSpend": {"Amount": actual, "Unit": "USD"}}
    if forecast is not None:
        spend["ForecastedSpend"] = {"Amount": forecast, "Unit": "USD"}
    return {
        "BudgetName": NAME,
        "BudgetType": "COST",
        "TimeUnit": "MONTHLY",
        "BudgetLimit": {"Amount": "5.0", "Unit": "USD"},
        "CalculatedSpend": spend,
        "LastUpdatedTime": UPDATED,
    }


class Clock:
    now = 0.0

    def __call__(self):
        return self.now


@pytest.fixture
def aws():
    """Stubbed Budgets and STS clients. Each test queues the answers that it expects."""
    budgets = boto3.client("budgets", region_name="us-east-1")
    sts = boto3.client("sts", region_name="us-east-1")
    with Stubber(budgets) as budgets_stub, Stubber(sts) as sts_stub:
        sts_stub.add_response("get_caller_identity",
                              {"Account": ACCOUNT, "Arn": f"arn:aws:iam::{ACCOUNT}:user/test", "UserId": "AIDATEST"})
        yield budgets, sts, budgets_stub
        budgets_stub.assert_no_pending_responses()


def expect_describe(stub, **kwargs):
    stub.add_response("describe_budget", {"Budget": budget(**kwargs)},
                      {"AccountId": ACCOUNT, "BudgetName": NAME})


def test_parse_budget():
    assert home_lab_cost.parse_budget(budget()) == {
        "budget": NAME, "unit": "USD", "actual": 1.234, "forecast": 2.5, "limit": 5.0,
        "updated": "2026-12-18T16:07:34+00:00",
    }


def test_parse_budget_without_a_forecast():
    assert home_lab_cost.parse_budget(budget(forecast=None))["forecast"] is None


def test_parse_budget_before_aws_calculates_the_spend():
    raw = budget()
    del raw["CalculatedSpend"]
    parsed = home_lab_cost.parse_budget(raw)
    assert (parsed["actual"], parsed["forecast"], parsed["unit"]) == (None, None, "USD")


def test_keeps_the_answer_for_max_age(aws):
    budgets, sts, stub = aws
    clock = Clock()
    cost = home_lab_cost.BudgetCost(budgets, sts, NAME, max_age=3600, clock=clock)

    expect_describe(stub, actual="1.0")
    assert cost.get()["actual"] == 1.0
    clock.now = 3599
    assert cost.get()["actual"] == 1.0  # From the cache. A call to AWS here would fail the Stubber

    expect_describe(stub, actual="2.0")
    clock.now = 3600
    assert cost.get()["actual"] == 2.0  # The STS stub has one answer only, so the account ID is kept


# ---------- HTTP server ----------
@pytest.fixture
def serve(aws):
    budgets, sts, stub = aws
    cost = home_lab_cost.BudgetCost(budgets, sts, NAME, max_age=3600)
    server = http.server.HTTPServer(("127.0.0.1", 0), home_lab_cost.make_handler(cost))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}", stub
    server.shutdown()


def get(url):
    try:
        with urllib.request.urlopen(url, timeout=5) as resp:
            return resp.status, resp.headers["Content-Type"], json.load(resp)
    except urllib.error.HTTPError as err:
        return err.code, err.headers["Content-Type"], json.load(err)


def test_serves_the_spend_as_json(serve):
    url, stub = serve
    expect_describe(stub)
    assert get(f"{url}/") == (200, "application/json", home_lab_cost.parse_budget(budget()))


def test_unknown_path_is_404(serve):
    url, _ = serve
    status, _, body = get(f"{url}/cost")
    assert status == 404 and "error" in body


def test_aws_error_is_502_and_the_next_request_tries_again(serve):
    url, stub = serve
    stub.add_client_error("describe_budget", "AccessDeniedException", "not allowed")
    status, _, body = get(f"{url}/")
    assert status == 502 and "AWS" in body["error"]

    expect_describe(stub)
    assert get(f"{url}/")[0] == 200


def test_missing_config_exits_2():
    env = {k: v for k, v in os.environ.items() if k != "BUDGET_NAME"}
    result = subprocess.run([sys.executable, str(SCRIPT), "--once"], env=env,
                            capture_output=True, text=True, timeout=30)
    assert result.returncode == 2
    assert "BUDGET_NAME" in result.stderr
