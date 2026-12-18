FROM python:3.12-slim-bookworm AS build
ARG LIBPOSTAL_REF=v1.1
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl git build-essential autoconf automake libtool pkg-config \
    && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 --branch "${LIBPOSTAL_REF}" https://github.com/openvenues/libpostal.git /tmp/libpostal \
    && cd /tmp/libpostal && ./bootstrap.sh \
    && if [ "${TARGETARCH}" = "arm64" ]; then ./configure --datadir=/opt/libpostal-data --disable-sse2; else ./configure --datadir=/opt/libpostal-data; fi \
    && make -j2 && make install && ldconfig
RUN pip wheel --no-cache-dir --wheel-dir=/wheels postal==1.1.11

FROM python:3.12-slim-bookworm
COPY --from=build /usr/local/lib/libpostal.so* /usr/local/lib/
COPY --from=build /opt/libpostal-data /opt/libpostal-data
COPY --from=build /wheels /wheels
RUN ldconfig && pip install --no-cache-dir --no-index --find-links=/wheels postal==1.1.11 && rm -rf /wheels \
    && useradd -r -u 10001 parser
WORKDIR /app
COPY server.py ./
USER parser
EXPOSE 8081
CMD ["python", "-u", "server.py"]
