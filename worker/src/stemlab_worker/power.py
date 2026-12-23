"""Evita que Windows ejecute la separación en modo de bajo consumo.

Windows 11 puede pasar los procesos sin ventana visible a EcoQoS: menos frecuencia y, en
procesadores híbridos, solo núcleos eficientes. Una separación puede tardar varias veces más.
https://learn.microsoft.com/windows/win32/api/processthreadsapi/nf-processthreadsapi-setprocessinformation
"""

import ctypes
import logging
import sys

logger = logging.getLogger(__name__)

_PROCESS_POWER_THROTTLING = 4  # PROCESS_INFORMATION_CLASS.ProcessPowerThrottling
_EXECUTION_SPEED = 0x1


class _ThrottlingState(ctypes.Structure):
    _fields_ = [
        ("Version", ctypes.c_uint32),
        ("ControlMask", ctypes.c_uint32),
        ("StateMask", ctypes.c_uint32),
    ]


def set_power_saving(enabled: bool) -> bool:
    """Fija el modo de este proceso. Devuelve si se aplicó; fuera de Windows no hace nada."""
    if sys.platform != "win32":
        return False
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.GetCurrentProcess.restype = ctypes.c_void_p
    kernel32.SetProcessInformation.argtypes = [
        ctypes.c_void_p,
        ctypes.c_int,
        ctypes.c_void_p,
        ctypes.c_uint32,
    ]
    state = _ThrottlingState(1, _EXECUTION_SPEED, _EXECUTION_SPEED if enabled else 0)
    applied = kernel32.SetProcessInformation(
        kernel32.GetCurrentProcess(),
        _PROCESS_POWER_THROTTLING,
        ctypes.byref(state),
        ctypes.sizeof(state),
    )
    if not applied:
        logger.warning("no se pudo fijar el modo de energía: error %d", ctypes.get_last_error())
    return bool(applied)
