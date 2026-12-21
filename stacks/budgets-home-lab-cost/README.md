# Home lab cost

This Docker Compose stack serves the AWS cost of the home lab this month to Home Assistant. The cost comes from the `home-lab` AWS Budget, which filters on the `project` = `home-lab` cost allocation tag. The CDK app in the repo root creates the budget and the `budgets-home-lab-cost` IAM user that the service uses. GitHub Actions builds the image of the service and pushes it to GHCR as `ghcr.io/raaedkabir/budgets-home-lab-cost`.

## What the service does

- A GET request to `/` returns the spend of the budget as JSON:

  ```json
  {"budget": "home-lab", "unit": "USD", "actual": 1.23, "forecast": 1.5, "limit": 5.0, "updated": "2026-12-18T16:07:34+00:00"}
  ```

  `actual` is the cost this month, and `forecast` is the cost that AWS expects at the end of the month. `updated` is when AWS last calculated the spend. An amount that AWS has not calculated yet is `null`
- AWS updates the spend of a budget up to three times a day, so the service keeps each answer for 3600 seconds (`CACHE_SECONDS`). Requests in that time get the same answer without a call to AWS
- If AWS fails, the request gets status 502, and the service logs the error. The next request asks AWS again

## Deployment steps

1. Publish the image: push this folder to `main` on GitHub. The `budgets-home-lab-cost` workflow runs the tests, then pushes the image. The first time, make the package public: on GitHub, open the `budgets-home-lab-cost` package, then Package settings, and change the visibility to Public. GitHub creates new packages as private, and the NAS cannot pull a private image without a login.

2. Deploy `NasDnsStack` in the repo root (see the root `README.md`). Its outputs have the name of the budget and the command that creates the access key.

3. On the NAS, create a Docker Compose stack with the name `budgets-home-lab-cost` from `compose.yaml`. The stack needs no other files.

4. In the `.env` file of the stack, set the variables from `.env.example`:

   - `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`: the output of `aws iam create-access-key --user-name budgets-home-lab-cost`
   - `BUDGET_NAME`: the `BudgetName` output of `NasDnsStack`, `home-lab`

5. In the folder of the stack, run the service once. It prints the spend of the budget, and the exit code is 0 if AWS answers:

   ```zsh
   docker compose run --rm budgets-home-lab-cost --once
   ```

6. Start the stack: `docker compose up -d`. Then `curl http://<NAS IP address>:8150/` must return the JSON.

7. In Home Assistant, open `configuration.yaml` with the File editor app, and add this REST resource. If the file already has a `rest:` key, add only the list item under it:

   ```yaml
   rest:
     - resource: http://192.168.18.167:8150/
       scan_interval: 3600
       sensor:
         - name: Home lab AWS cost
           unique_id: home_lab_aws_cost
           value_template: "{{ value_json.actual }}"
           availability: "{{ value_json.actual is not none }}"
           device_class: monetary
           unit_of_measurement: USD
           json_attributes:
             - limit
             - updated
         - name: Home lab AWS cost forecast
           unique_id: home_lab_aws_cost_forecast
           value_template: "{{ value_json.forecast }}"
           availability: "{{ value_json.forecast is not none }}"
           device_class: monetary
           unit_of_measurement: USD
   ```

   In **Tools** > **YAML**, choose **Check configuration**, and then reload **REST entities and notify services**. Home Assistant creates `sensor.home_lab_aws_cost` and `sensor.home_lab_aws_cost_forecast`.

8. Add the sensors to a dashboard, for example with a tile card:

   ```yaml
   type: tile
   entity: sensor.home_lab_aws_cost
   name: Home lab AWS cost
   icon: mdi:aws
   features:
     - type: trend-graph
       hours_to_show: 168
   ```

## Notes

- The budget has only the costs of resources with the `project` = `home-lab` tag. The resources got the tag on 2026-12-18. Route 53 charges the monthly fee of each hosted zone at the start of the month, so the first full month in the budget is January 2027.
- AWS needs some history to forecast the spend of a new budget. Until it has a forecast, `forecast` is `null`, and the forecast sensor is unavailable.
- The service has no authentication. Any device on the LAN can read the cost. Do not forward port 8150 to the internet.
- If port 8150 is in use on the NAS, change the left side of the `ports` entry in `compose.yaml`, and the port in the `resource` URL in Home Assistant.
- Home Assistant asks the service every 3600 seconds (`scan_interval`). The service calls DescribeBudget at most every 3600 seconds (`CACHE_SECONDS`), and after each start. That is about 24 calls a day, however often Home Assistant asks. Budgets without actions are free. AWS lists no charge for DescribeBudget, but its pricing pages also do not say that the call is free. Cost Explorer shows any charge under the service AWS Budgets.
- The service also calls STS GetCallerIdentity once after each start, to get the account ID. That call needs no IAM permission.
- The `budgets-home-lab-cost` IAM user can only read the `home-lab` budget.
- To run the service without Docker, install [uv](https://docs.astral.sh/uv/), set the same environment variables, and run `uv run --no-dev home_lab_cost.py` in this folder.
- The `budgets-home-lab-cost` workflow (`.github/workflows/budgets-home-lab-cost.yml`) runs on each push to `main` that changes this folder. It runs the tests, then pushes the image with the tags `latest` and `sha-<commit>`. To test a branch, start the workflow by hand on that branch. That run pushes only the `sha-<commit>` tag, so `latest` stays on `main`. To roll back, set the image in `compose.yaml` to a `sha-<commit>` tag.
- To get a newer image on the NAS, run `docker compose pull && docker compose up -d`.
- To build the image on your computer, run `docker build -t budgets-home-lab-cost .` in this folder.
- `.dockerignore` sends only `pyproject.toml`, `uv.lock`, and `home_lab_cost.py` to the image build, so `.env` is never in the image.
- To change a dependency, run `uv add` or `uv remove` in this folder. They update `pyproject.toml` and `uv.lock`. The image build stops if `uv.lock` does not match `pyproject.toml`.
- To run the tests, which use botocore's Stubber and not AWS:

  ```zsh
  uv run pytest
  ```
