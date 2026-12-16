# RF-22. The runtime must supply the certificate directory read-only.
FROM docker.io/nginx/nginx-unprivileged:1.30.9-alpine@sha256:4d4a6da0f8f556d28219a23cf9560936a6c340575989adb5446e56847bf74829

USER 0:0
RUN apk upgrade --no-cache \
  && (command -v curl || apk add --no-cache curl) \
  && mkdir -p /etc/nginx/certs
COPY nginx.conf /etc/nginx/nginx.conf

USER 101:101
# The project supplies a complete configuration. Skip image template writers.
ENTRYPOINT []
CMD ["nginx", "-g", "daemon off;"]
STOPSIGNAL SIGQUIT
EXPOSE 8080 8443
HEALTHCHECK --interval=10s --timeout=5s --retries=8 --start-period=10s \
  CMD ["curl", "--silent", "--fail", "--max-time", "4", "--cacert", "/etc/nginx/certs/server.crt", "--output", "/dev/null", "https://127.0.0.1:8443/api/health"]
