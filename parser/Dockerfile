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
COPY postal_bridge.c /tmp/postal_bridge.c
RUN cc -O2 -Wall -Wextra -shared -fPIC /tmp/postal_bridge.c -o /usr/local/lib/libdrs_postal.so -lpostal

FROM python:3.12-slim-bookworm
COPY --from=build /usr/local/lib/libpostal.so* /usr/local/lib/
COPY --from=build /opt/libpostal-data /opt/libpostal-data
COPY --from=build /usr/local/lib/libdrs_postal.so /usr/local/lib/
RUN ldconfig && useradd -r -u 10001 parser
WORKDIR /app
COPY server.py postal_adapter.py ./
USER parser
# Verify the installed libraries and model as the runtime user during image build.
RUN python -c "from postal_adapter import parse_address; assert parse_address('1 Test Street, Vietnam')"
EXPOSE 8081
CMD ["python", "-u", "server.py"]
