# Edge reverse proxy: TLS termination + rate limiting (RF-22)
FROM nginx:1.30.8-alpine

RUN apk add --no-cache openssl \
  && mkdir -p /etc/nginx/certs \
  && printf '%s\n' \
    '[req]' \
    'default_bits=2048' \
    'prompt=no' \
    'distinguished_name=dn' \
    'x509_extensions=v3_req' \
    '[dn]' \
    'CN=127.0.0.1' \
    '[v3_req]' \
    'subjectAltName=IP:127.0.0.1,DNS:localhost' \
    > /tmp/openssl.cnf \
  && openssl req -x509 -nodes -days 825 -newkey rsa:2048 \
    -keyout /etc/nginx/certs/server.key \
    -out /etc/nginx/certs/server.crt \
    -config /tmp/openssl.cnf

COPY nginx.conf /etc/nginx/nginx.conf

EXPOSE 80 443

HEALTHCHECK --interval=10s --timeout=5s --retries=8 --start-period=10s \
  CMD wget -qO- --no-check-certificate https://127.0.0.1/api/health >/dev/null || exit 1
