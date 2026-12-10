# ---- Stage 1: fetch source at a pinned commit ----
FROM alpine:3.20 AS source
RUN apk add --no-cache git
ARG GIT_SHA=4c1b5c28122ae89e47e690208ab4fef706340f88
WORKDIR /src
RUN git init . && \
    git remote add origin https://github.com/spring-petclinic/spring-petclinic-angular.git && \
    git fetch --depth 1 origin ${GIT_SHA} && \
    git checkout FETCH_HEAD

# ---- Stage 2: build the Angular app ----
FROM node:24-alpine AS build
WORKDIR /workspace
COPY --from=source /src/ ./
ARG API_URL=/api/
RUN sed -i "s#REST_API_URL: .*#REST_API_URL: '${API_URL}'#" src/environments/environment.prod.ts
RUN npm ci
RUN npm run build -- --configuration production
RUN if [ -d dist/browser ]; then cp -r dist/browser /out; else cp -r dist /out; fi

# ---- Stage 3: nginx serving static files, non-root ----
FROM nginxinc/nginx-unprivileged:1.27-alpine
COPY docker/ui/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /out/ /usr/share/nginx/html/
EXPOSE 8080