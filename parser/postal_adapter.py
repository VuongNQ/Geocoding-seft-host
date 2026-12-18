"""Only the libpostal parse API is exposed; Python stdlib, no pip dependencies."""
import atexit
import ctypes
import os
from pathlib import Path

_lib = ctypes.CDLL("libdrs_postal.so")
_lib.drs_postal_setup.argtypes = [ctypes.c_char_p]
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

_data_dir = Path(os.environ.get("DRS_LIBPOSTAL_DATA_DIR", "/opt/libpostal-data/libpostal"))
for required in (
    "transliteration/transliteration.dat",
    "numex/numex.dat",
    "address_expansions/address_dictionary.dat",
):
    path = _data_dir / required
    if not path.is_file() or path.stat().st_size == 0:
        raise RuntimeError(f"Missing or empty Libpostal data file: {path}")
if not (_data_dir / "address_parser").is_dir():
    raise RuntimeError(f"Missing Libpostal parser model: {_data_dir / 'address_parser'}")
if not _lib.drs_postal_setup(os.fsencode(_data_dir)):
    raise RuntimeError(f"Libpostal model initialization failed: {_data_dir}")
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
