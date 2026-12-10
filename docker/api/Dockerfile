# ---- Stage 1: fetch source at a pinned commit ----
FROM alpine:3.20 AS source
RUN apk add --no-cache git
ARG GIT_SHA=476026ae8bc519b197bc70d55f936b3c6449972d
WORKDIR /src
RUN git init . && \
    git remote add origin https://github.com/spring-petclinic/spring-petclinic-rest.git && \
    git fetch --depth 1 origin ${GIT_SHA} && \
    git checkout FETCH_HEAD

# ---- Stage 2: build the jar ----
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /build
COPY --from=source /src/ ./
RUN mvn -B -DskipTests package

# ---- Stage 3: small runtime image ----
FROM eclipse-temurin:21-jre-alpine
RUN addgroup -S -g 10001 app && adduser -S -u 10001 -G app app
WORKDIR /app
COPY --from=build /build/target/*.jar app.jar
USER 10001
EXPOSE 9966
ENV SERVER_SERVLET_CONTEXT_PATH=/ \
    JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=75"
ENTRYPOINT ["java", "-jar", "/app/app.jar"]