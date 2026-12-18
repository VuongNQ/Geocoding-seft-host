"""Only the libpostal parse API is exposed; Python stdlib, no pip dependencies."""
import atexit
import ctypes

_lib = ctypes.CDLL("libdrs_postal.so")
_lib.drs_postal_setup.argtypes = []
_lib.drs_postal_setup.restype = ctypes.c_int
_lib.drs_postal_teardown.argtypes = []
_lib.drs_postal_teardown.restype = None
_lib.drs_postal_parse.argtypes = [ctypes.c_char_p]
_lib.drs_postal_parse.restype = ctypes.c_void_p
_lib.drs_postal_count.argtypes = [ctypes.c_void_p]
_lib.drs_postal_count.restype = ctypes.c_size_t
for accessor in (_lib.drs_postal_value, _lib.drs_postal_label):
    accessor.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
    accessor.restype = ctypes.c_char_p
_lib.drs_postal_free.argtypes = [ctypes.c_void_p]
_lib.drs_postal_free.restype = None

if not _lib.drs_postal_setup():
    raise RuntimeError("Libpostal model initialization failed")
atexit.register(_lib.drs_postal_teardown)


def parse_address(address):
    if "\x00" in address:
        raise ValueError("Embedded NUL is not supported")
    result = _lib.drs_postal_parse(address.encode("utf-8"))
    if not result:
        raise RuntimeError("Libpostal parse failed")
    try:
        return [
            (
                _lib.drs_postal_value(result, i).decode("utf-8"),
                _lib.drs_postal_label(result, i).decode("utf-8"),
            )
            for i in range(_lib.drs_postal_count(result))
        ]
    finally:
        _lib.drs_postal_free(result)
