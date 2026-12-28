# Spring Petclinic on Kubernetes: Helm, Gateway API and HPA

This repository deploys the public [Spring Petclinic Angular UI](https://github.com/spring-petclinic/spring-petclinic-angular) and [Spring Petclinic REST API](https://github.com/spring-petclinic/spring-petclinic-rest) to a local Docker Desktop Kubernetes cluster. Traffic enters through Envoy Gateway (Gateway API), and both services autoscale on CPU. A k6 load test demonstrates scale-up and scale-down.

| Item | Value |
|---|---|
| Namespace | `petclinic-dev` |
| Gateway controller | Envoy Gateway v1.9.4 |
| Autoscaling | HPA on both services, target 70% CPU (UI 2-5 pods, API 2-6 pods) |
| Load test | k6 |

## Task status

| # | Task | Status |
|---|---|---|
| 1 | Multi-stage Dockerfiles (build from source, non-root, versioned tags, no `latest`) | Done |
| 2 | Helm chart with Deployment, Service, ConfigMap/Secret, Gateway and HTTPRoute | Done |
| 3 | Resource requests/limits and readiness/liveness probes on all pods | Done |
| 4 | HPA for both services (min 2 pods, scale at 70% CPU) | Done |
| 5 | Load test proving scale-up and scale-down | Done (see Results) |

## Architecture

```
            +-------------------------+
            |  Gateway (Gateway API)  |
            |  /     -> UI Service    |
            |  /api  -> API Service   |
            +-----------+-------------+
                        |
          +-------------+-------------+
          v                           v
   +-------------+             +-------------+
   | UI Service  |             | API Service |
   +------+------+             +------+------+
          |                           |
     UI Pod 1..5                 API Pod 1..6
     (HPA: 2-5 pods)             (HPA: 2-6 pods)
```

The browser loads the UI from `/`, and the UI calls the API on the same origin at `/api/...`. The Gateway chooses the most specific path match, so `/api` goes to the API and everything else goes to the UI.

## Repository layout

```
docker/
  api/Dockerfile          Multi-stage build of spring-petclinic-rest
  ui/Dockerfile           Multi-stage build of spring-petclinic-angular
  ui/nginx.conf           nginx config (SPA fallback, port 8080)
charts/petclinic/         Helm chart
  Chart.yaml
  values.yaml
  templates/              Deployments, Services, ConfigMap, Secret, HPAs, Gateway, HTTPRoute
loadtest/loadtest.js      k6 load test
docs/screenshots/         HPA scaling evidence
```

## Tested environment

| Component | Version |
|---|---|
| Kubernetes | Docker Desktop (kind-based), node image `kindest/node:v1.34.3` |
| Envoy Gateway | v1.9.4 (Helm chart `oci://docker.io/envoyproxy/gateway-helm`) |
| metrics-server | v0.9.0, installed from the official Helm chart |
| k6 | Run from the host against `http://localhost` |

## Design decisions

### Dockerfiles (task 1)

- Both are multi-stage and build from source. The first stage fetches the upstream repository at a pinned commit, set by the `GIT_SHA` build argument, so builds are repeatable.
  - API: `476026ae8bc519b197bc70d55f936b3c6449972d`
  - UI: `4c1b5c28122ae89e47e690208ab4fef706340f88`
- Base images are pinned to specific tags. Application images are tagged `1.0.0`; `latest` is never used.
- Both run as non-root. The API runs as UID 10001 on a JRE-only image, and the UI runs on `nginxinc/nginx-unprivileged` (port 8080).
- **API context path.** The app's default context path is `/petclinic`. The image sets `SERVER_SERVLET_CONTEXT_PATH=/` so the API serves `/api/...` directly and the Gateway needs no path rewrite.
- **UI API address.** The upstream production setting points the browser at `http://localhost:9966/petclinic/api/`. The build rewrites it to `/api/` (build argument `API_URL`), so the browser calls the Gateway on the same origin.

### Helm chart (tasks 2 to 4)

- One chart with `api`, `ui` and `gateway` blocks in `values.yaml`.
- Templates: a Deployment and Service per app, an API ConfigMap and Secret, an HPA per app, and a `GatewayClass`, `Gateway` and `HTTPRoute`.
- **Resources.** Requests and limits are set on every pod. HPA utilisation is calculated against the CPU request, so requests are required for autoscaling.

  | | CPU request / limit | Memory request / limit |
  |---|---|---|
  | API | 250m / 1 | 512Mi / 768Mi |
  | UI | 50m / 200m | 64Mi / 128Mi |

- **Probes.** The API has startup, readiness (`/actuator/health/readiness`) and liveness (`/actuator/health/liveness`) probes. The startup probe gives Spring Boot time to boot before liveness checks begin. The UI has readiness and liveness probes on `/`.
- **Replica ownership.** `replicas` is omitted from the Deployments when the HPA is enabled, so the HPA owns the replica count.
- **HPA.** Minimum 2 pods, target 70% average CPU, and a 60-second scale-down stabilisation window so scale-down is visible within minutes (the Kubernetes default is 5 minutes).
- **Pod security.** Pods run as non-root with privilege escalation disabled and all capabilities dropped.

## Prerequisites

- Docker Desktop with Kubernetes enabled
- `kubectl`, `helm`, `docker` and `k6` installed
- `kubectl config current-context` shows `docker-desktop`

## Setup

### 1. Install metrics-server

Docker Desktop's kubelet uses a self-signed certificate, so metrics-server needs `--kubelet-insecure-tls`:

```
helm repo add metrics-server https://kubernetes-sigs.github.io/metrics-server/
helm repo update
helm upgrade --install metrics-server metrics-server/metrics-server -n kube-system --set "args[0]=--kubelet-insecure-tls"
kubectl top nodes
```

`kubectl top nodes` prints CPU and memory figures after about a minute.

### 2. Install Envoy Gateway

```
helm install eg oci://docker.io/envoyproxy/gateway-helm --version v1.9.4 -n envoy-gateway-system --create-namespace
kubectl wait --timeout=5m -n envoy-gateway-system deployment/envoy-gateway --for=condition=Available
```

### 3. Create the namespace

```
kubectl create namespace petclinic-dev
```

## Build

Run from the repository root.

```
docker build -t petclinic-api:1.0.0 docker/api
docker build -f docker/ui/Dockerfile -t petclinic-ui:1.0.0 .
```

The UI build context is the repository root because its Dockerfile copies `docker/ui/nginx.conf`.

Optional local checks:

```
docker run --rm -p 9966:9966 petclinic-api:1.0.0     # http://localhost:9966/api/pettypes
docker run --rm -p 8081:8080 petclinic-ui:1.0.0      # http://localhost:8081
```

### Make the images available to the cluster

Docker Desktop's kind-based cluster does not read images from the local Docker image store, so pods can fail with `ErrImagePull` / `ImagePullBackOff`. Push the images to a public registry. Replace `YOUR_REGISTRY_USER` with your Docker Hub username:

```
docker login
docker tag petclinic-api:1.0.0 YOUR_REGISTRY_USER/petclinic-api:1.0.0
docker tag petclinic-ui:1.0.0 YOUR_REGISTRY_USER/petclinic-ui:1.0.0
docker push YOUR_REGISTRY_USER/petclinic-api:1.0.0
docker push YOUR_REGISTRY_USER/petclinic-ui:1.0.0
```

Both repositories must be public so the cluster can pull them without credentials.

## Deploy

```
helm lint charts/petclinic
helm upgrade --install petclinic charts/petclinic -n petclinic-dev --set api.image.repository=YOUR_REGISTRY_USER/petclinic-api --set ui.image.repository=YOUR_REGISTRY_USER/petclinic-ui
```

Verify:

```
kubectl get pods,svc,hpa,gateway,httproute -n petclinic-dev
```

Expected:
- 2 `petclinic-api` pods and 2 `petclinic-ui` pods, all `Running` and `1/1`
- both HPAs showing a CPU figure such as `2%/70%` (`<unknown>` during the first minute is normal)
- the Gateway `PROGRAMMED: True`

Open the application:
- UI: http://localhost/
- API: http://localhost/api/pettypes

## Test

The k6 script (`loadtest/loadtest.js`) ramps virtual users up, holds at peak, then ramps down to zero. Each iteration requests `/`, `/api/owners`, `/api/pettypes` and `/api/vets`. Thresholds: failed requests under 5% and p(95) latency under 2 seconds.

Open two terminals to watch scaling, and optionally a third for CPU:

```
kubectl get hpa -n petclinic-dev -w
kubectl get pods -n petclinic-dev -w
kubectl top pods -n petclinic-dev
```

Run the test:

```
k6 run loadtest/loadtest.js
```

After the run, show the autoscaler's decisions:

```
kubectl describe hpa petclinic-api -n petclinic-dev
kubectl describe hpa petclinic-ui -n petclinic-dev
```

Each `SuccessfulRescale` entry in the Events section records one scaling decision.

## Results

### Load test (k6, up to 100 virtual users, 6m30s)

| Metric | Result |
|---|---|
| Total requests | 324,156 |
| Failed requests | 0.00% |
| Checks passed | 100% (324,156 of 324,156) |
| Throughput | about 831 requests/s |
| Latency p(95) | 127.73 ms (threshold: under 2000 ms) |
| Thresholds | Both passed |

### Autoscaling

Scaling events recorded by the HPA during the run:

| Service | Scale-up | Scale-down |
|---|---|---|
| UI (2-5 pods) | 2 → 3 → 4 → 5 (maximum), reason: CPU above the 70% target | 5 → 4 → 2, reason: all metrics below target, about 3 minutes after reaching the peak |
| API (2-6 pods) | 2 → 4 → 6 (maximum), reason: CPU above the 70% target | 6 → 2, reason: all metrics below target, about 7 minutes after reaching the peak |

Timings are read from the age column of the HPA events, so they are approximate. After the test, both services settled at 2 replicas with CPU between 1% and 5% of request.

#### API HPA events (`kubectl describe hpa petclinic-api -n petclinic-dev`)

| Age | Event | Reason |
|---|---|---|
| 39m | New size: 4 | CPU utilisation (percentage of request) above target |
| 39m | New size: 6 (maximum) | CPU utilisation (percentage of request) above target |
| 32m | New size: 2 (minimum) | All metrics below target |

Configuration confirmed by the same output: min replicas 2, max replicas 6, CPU target 70%, scale-down stabilisation window 60 seconds, and scale-up allowed by up to 4 pods or 100% every 15 seconds. At capture time the API reported 2 current / 2 desired pods with CPU at 1% of request. Events marked `(x2 over ...)` also occurred once earlier in the release's life, before the load test.

#### UI HPA events (`kubectl describe hpa petclinic-ui -n petclinic-dev`)

| Age | Event | Reason |
|---|---|---|
| 18m | New size: 3 | CPU utilisation (percentage of request) above target |
| 17m | New size: 4 | CPU utilisation (percentage of request) above target |
| 16m | New size: 5 (maximum) | CPU utilisation (percentage of request) above target |
| 13m | New size: 4 | All metrics below target |
| 13m | New size: 2 (minimum) | All metrics below target |

At capture time the UI reported 2 current / 2 desired pods with CPU at 2% of request.

### Screenshots

Evidence is stored in `docs/screenshots/`:

| Evidence | File |
|---|---|
| HPA at baseline: 2 replicas, CPU around 1-5% | `docs/screenshots/01-baseline-hpa.png` |
| UI HPA events: 2 → 5 → 2 | `docs/screenshots/02-ui-hpa-events.png` |
| API HPA events: 2 → 6 → 2 | `docs/screenshots/03-api-hpa-events.png` |

**HPA at baseline (2 replicas, CPU 1-5% of request, target 70%)**

![HPA at baseline](docs/screenshots/01-baseline-hpa.png)

**UI HPA: scaled 2 → 5 and back to 2**

![UI HPA events](docs/screenshots/02-ui-hpa-events.png)

**API HPA: scaled 2 → 4 → 6 and back to 2**

![API HPA events](docs/screenshots/03-api-hpa-events.png)

## Rollback

Helm keeps a revision history of every release.

1. List revisions:
   ```
   helm history petclinic -n petclinic-dev
   ```
2. Roll back to a chosen revision (replace `1` with the revision number you want):
   ```
   helm rollback petclinic 1 -n petclinic-dev
   ```
3. Verify:
   ```
   helm history petclinic -n petclinic-dev
   kubectl get pods -n petclinic-dev
   ```

A rollback creates a new revision that reuses the earlier revision's configuration. To roll back a single Deployment instead, use `kubectl rollout undo deployment/petclinic-api -n petclinic-dev`.

### Rollback walkthrough

To see a rollback end to end, deploy a change that cannot work, then recover:

```
helm upgrade petclinic charts/petclinic -n petclinic-dev --reuse-values --set api.image.tag=9.9.9
kubectl get pods -n petclinic-dev
```

The new API pod shows `ErrImagePull`, while the existing pods keep serving traffic, because a rolling update does not remove old pods until the new one is ready. Find the last good revision and roll back:

```
helm history petclinic -n petclinic-dev
helm rollback petclinic <last-good-revision> -n petclinic-dev
kubectl get pods -n petclinic-dev
```

Replace `<last-good-revision>` with the revision number from the history output.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `ErrImagePull` / `ImagePullBackOff` | The cluster cannot see local images. Push to a public registry and set the image repositories (see Build). |
| HPA shows `<unknown>` | metrics-server is not running or lacks `--kubelet-insecure-tls`. Check `kubectl top pods`. |
| `/api/...` returns 404 | The API context path is still `/petclinic`. Check `SERVER_SERVLET_CONTEXT_PATH=/` in the ConfigMap. |
| UI loads but shows no data | The UI build still points at `localhost:9966`. Rebuild with `API_URL=/api/`. |
| `docker run` fails with "port is already allocated" | An earlier container still holds the port. Run `docker ps`, then `docker stop <name>`. |
| Gateway has no address | Check `kubectl get svc -n envoy-gateway-system` and that Docker Desktop's load balancer is working. |
| Helm install of Envoy Gateway says "not found" | The chart version is not published. Check it with `helm show chart oci://docker.io/envoyproxy/gateway-helm --version <version>`. |

## Known limitations

- The API uses its default in-memory H2 database, so each pod has its own separate data. A write made through one pod is not visible on another. This is acceptable for a scaling demonstration; a shared PostgreSQL database would be the fix for real use.
- The Kubernetes Secret holds only placeholder datasource values. Secrets are base64-encoded, not encrypted, so real credentials need a secrets manager or sealed secrets.
- The Gateway listens on plain HTTP, with no TLS.
- The default Envoy proxy image shipped with Envoy Gateway 1.9.x may trust certificate authorities that have since been revoked. This does not matter for a local demo, but it should be reviewed before exposing a gateway to the internet.

## Clean up

```
helm uninstall petclinic -n petclinic-dev
kubectl delete namespace petclinic-dev
helm uninstall eg -n envoy-gateway-system
helm uninstall metrics-server -n kube-system
```
