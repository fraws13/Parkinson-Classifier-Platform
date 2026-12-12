"""Own the Chromium worker, its descendants, and its disposable profile."""

import ctypes
from ctypes import wintypes
import os
from queue import Empty, Queue
import signal
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread
import time

from docker_stack import EnvironmentError


class WindowsJob:
    """Keep the Windows worker and its descendants in a kill-on-close job."""

    def __init__(self):
        size_t = ctypes.c_size_t

        class BasicLimits(ctypes.Structure):
            _fields_ = [
                ('process_time', ctypes.c_longlong), ('job_time', ctypes.c_longlong),
                ('flags', wintypes.DWORD), ('min_working_set', size_t), ('max_working_set', size_t),
                ('active_process_limit', wintypes.DWORD), ('affinity', size_t),
                ('priority', wintypes.DWORD), ('scheduling_class', wintypes.DWORD),
            ]

        class JobLimits(ctypes.Structure):
            _fields_ = [
                ('basic', BasicLimits), ('io_counters', ctypes.c_ulonglong * 6),
                ('process_memory', size_t), ('job_memory', size_t),
                ('peak_process_memory', size_t), ('peak_job_memory', size_t),
            ]

        api = ctypes.WinDLL('kernel32', use_last_error=True)
        handle, dword, boolean = wintypes.HANDLE, wintypes.DWORD, wintypes.BOOL
        api.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
        api.CreateJobObjectW.restype = handle
        api.SetInformationJobObject.argtypes = [handle, ctypes.c_int, ctypes.c_void_p, dword]
        api.SetInformationJobObject.restype = boolean
        api.OpenProcess.argtypes = [dword, boolean, dword]
        api.OpenProcess.restype = handle
        api.AssignProcessToJobObject.argtypes = [handle, handle]
        api.AssignProcessToJobObject.restype = boolean
        api.CloseHandle.argtypes = [handle]
        api.CloseHandle.restype = boolean
        self.api = api
        self.handle = api.CreateJobObjectW(None, None)
        if not self.handle:
            raise ctypes.WinError(ctypes.get_last_error())
        limits = JobLimits()
        limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not api.SetInformationJobObject(self.handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)):
            error = ctypes.get_last_error()
            self.close()
            raise ctypes.WinError(error)

    def assign(self, pid):
        # PROCESS_SET_QUOTA | PROCESS_TERMINATE
        process = self.api.OpenProcess(0x0101, False, pid)
        if not process:
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            if not self.api.AssignProcessToJobObject(self.handle, process):
                raise ctypes.WinError(ctypes.get_last_error())
        finally:
            self.api.CloseHandle(process)

    def close(self):
        self.api.CloseHandle(self.handle)


def remove_profile(profile):
    deadline = time.monotonic() + 6
    while True:
        try:
            profile.cleanup()
            return
        except OSError:
            if time.monotonic() >= deadline:
                raise EnvironmentError('Temporary Chromium profile cleanup failed') from None
            time.sleep(0.2)


def run_browser_session(argv, env, timeout=70):
    """Start the worker only after process containment is active."""
    windows = os.name == 'nt'
    profile = TemporaryDirectory(prefix='parkinson-integration-chromium-')
    job = process = None
    assigned = False
    try:
        if windows:
            job = WindowsJob()
        process = subprocess.Popen(
            argv, env={**env, 'TEST_BROWSER_PROFILE': profile.name}, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, encoding='utf-8', errors='replace', start_new_session=not windows,
        )
        if job:
            job.assign(process.pid)
            assigned = True
        lines = Queue()
        reader = Thread(target=lambda: lines.put(process.stdout.readline(32768)), daemon=True)
        reader.start()
        process.stdin.write('start\n')
        process.stdin.close()
        output = lines.get(timeout=timeout)
        if not output.endswith('\n'):
            raise EnvironmentError('Chromium worker returned no complete result')
        return output
    except Empty:
        raise EnvironmentError('Chromium session exceeded the parent deadline') from None
    except (OSError, UnicodeError):
        raise EnvironmentError('Chromium worker or process containment unavailable') from None
    finally:
        try:
            if job:
                job.close()
            if process:
                if not windows:
                    # The group leader has not been reaped. Its PID still identifies this session.
                    try:
                        os.killpg(process.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                elif not assigned:
                    process.kill()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    raise EnvironmentError('Chromium worker did not terminate') from None
                finally:
                    process.stdin.close()
                    process.stdout.close()
        finally:
            remove_profile(profile)
