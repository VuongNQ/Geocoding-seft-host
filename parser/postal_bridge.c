/* Minimal binding to libpostal's public parser API. No deduplication API. */
#include <libpostal/libpostal.h>
#include <stddef.h>

int drs_postal_setup(char *data_dir) {
    if (!libpostal_setup_datadir(data_dir)) return 0;
    if (!libpostal_setup_parser_datadir(data_dir)) {
        libpostal_teardown();
        return 0;
    }
    return 1;
}

void drs_postal_teardown(void) {
    libpostal_teardown_parser();
    libpostal_teardown();
}

libpostal_address_parser_response_t *drs_postal_parse(char *address) {
    return libpostal_parse_address(address, libpostal_get_address_parser_default_options());
}

size_t drs_postal_count(const libpostal_address_parser_response_t *result) {
    return result->num_components;
}

const char *drs_postal_value(const libpostal_address_parser_response_t *result, size_t index) {
    return index < result->num_components ? result->components[index] : NULL;
}

const char *drs_postal_label(const libpostal_address_parser_response_t *result, size_t index) {
    return index < result->num_components ? result->labels[index] : NULL;
}

void drs_postal_free(libpostal_address_parser_response_t *result) {
    libpostal_address_parser_response_destroy(result);
}
