FROM python:3.12-slim-bookworm AS build
# Pin source revision that uses GitHub model releases instead of legacy CloudFront.
ARG LIBPOSTAL_REF=25099c506612b34b23b1bfe286ca6321fcf06f35
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl git build-essential autoconf automake libtool pkg-config \
    && rm -rf /var/lib/apt/lists/*
RUN git init /tmp/libpostal \
    && cd /tmp/libpostal \
    && git remote add origin https://github.com/openvenues/libpostal.git \
    && git fetch --depth 1 origin "${LIBPOSTAL_REF}" \
    && git checkout --detach FETCH_HEAD \
    && ./bootstrap.sh \
    && if [ "${TARGETARCH}" = "arm64" ]; then ./configure --datadir=/opt/libpostal-data --disable-data-download --disable-sse2; else ./configure --datadir=/opt/libpostal-data --disable-data-download; fi \
    && make -j2 && make install && ldconfig

# Download each archive explicitly; fail immediately on HTTP or extraction errors.
# Dataset versions are pinned by the source's versions/{base_data,parser,language_classifier}.
FROM python:3.12-slim-bookworm AS models
ARG MODEL_VERSION=v1.0.0
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
RUN set -eux; \
    mkdir -p /opt/libpostal-data/libpostal; \
    for archive in libpostal_data.tar.gz parser.tar.gz language_classifier.tar.gz; do \
      curl --fail --show-error --location --retry 3 --retry-delay 2 \
        "https://github.com/openvenues/libpostal/releases/download/${MODEL_VERSION}/${archive}" -o "/tmp/${archive}"; \
      tar -xzf "/tmp/${archive}" --no-same-owner -C /opt/libpostal-data/libpostal; \
      rm "/tmp/${archive}"; \
    done; \
    test -s /opt/libpostal-data/libpostal/transliteration/transliteration.dat; \
    test -s /opt/libpostal-data/libpostal/numex/numex.dat; \
    test -s /opt/libpostal-data/libpostal/address_expansions/address_dictionary.dat; \
    test -d /opt/libpostal-data/libpostal/address_parser; \
    test -d /opt/libpostal-data/libpostal/language_classifier; \
    chmod -R a+rX /opt/libpostal-data; \
    du -sh /opt/libpostal-data/libpostal

FROM build AS bridge
COPY postal_bridge.c /tmp/postal_bridge.c
RUN cc -O2 -Wall -Wextra -shared -fPIC /tmp/postal_bridge.c -o /usr/local/lib/libdrs_postal.so -lpostal

FROM python:3.12-slim-bookworm
COPY --from=build /usr/local/lib/libpostal.so* /usr/local/lib/
COPY --from=models /opt/libpostal-data /opt/libpostal-data
COPY --from=bridge /usr/local/lib/libdrs_postal.so /usr/local/lib/
RUN ldconfig && useradd -r -u 10001 parser
ENV DRS_LIBPOSTAL_DATA_DIR=/opt/libpostal-data/libpostal
WORKDIR /app
COPY server.py postal_adapter.py ./
USER parser
# Verify the installed libraries and model as the runtime user during image build.
RUN python -c "from postal_adapter import parse_address; assert parse_address('1 Test Street, Vietnam')"
EXPOSE 8081
CMD ["python", "-u", "server.py"]
