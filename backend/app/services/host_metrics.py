"""Host hardware telemetry via psutil with Linux /host/proc and /host/sys support."""

from __future__ import annotations

import os
import platform
import socket
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import psutil

# Always bind psutil PROCFS_PATH to HOST_PROC for accurate host metrics inside Docker
psutil.PROCFS_PATH = os.getenv("HOST_PROC", "/proc")


class HostMetricsCollector:
    """Collects host CPU, RAM, disk, load, temperature, network rate, and uptime."""

    def __init__(self) -> None:
        self._last_net_ts: float | None = None
        self._last_net_rx: int = 0
        self._last_net_tx: int = 0
        # Prime cpu_percent counters so subsequent non-blocking calls return meaningful deltas
        try:
            psutil.cpu_percent(interval=None)
            psutil.cpu_percent(interval=None, percpu=True)
        except Exception:
            pass

    def _read_cpu_temp_c(self) -> float | None:
        """Read host CPU temperature from HOST_SYS/class/thermal or psutil sensors."""
        host_sys = os.getenv("HOST_SYS", "/sys")
        thermal_dir = Path(host_sys) / "class" / "thermal"
        temps: list[float] = []
        if thermal_dir.is_dir():
            try:
                for zone in sorted(thermal_dir.glob("thermal_zone*")):
                    temp_file = zone / "temp"
                    if not temp_file.is_file():
                        continue
                    try:
                        raw = temp_file.read_text(encoding="utf-8").strip()
                        val = float(raw)
                        celsius = val / 1000.0 if val > 200 else val
                        if 0.0 < celsius < 130.0:
                            type_file = zone / "type"
                            zone_type = (
                                type_file.read_text(encoding="utf-8").strip().lower()
                                if type_file.is_file()
                                else ""
                            )
                            if any(
                                k in zone_type
                                for k in ("x86_pkg", "cpu", "core", "k10temp", "acpitz", "soc")
                            ):
                                return round(celsius, 1)
                            temps.append(celsius)
                    except (OSError, ValueError):
                        continue
            except OSError:
                pass
        if temps:
            return round(max(temps), 1)

        if hasattr(psutil, "sensors_temperatures"):
            try:
                sensor_map = psutil.sensors_temperatures() or {}
                for key in ("coretemp", "k10temp", "cpu_thermal", "acpitz"):
                    entries = sensor_map.get(key)
                    if entries:
                        valid = [e.current for e in entries if e.current and 0 < e.current < 130]
                        if valid:
                            return round(max(valid), 1)
                for entries in sensor_map.values():
                    valid = [e.current for e in entries if e.current and 0 < e.current < 130]
                    if valid:
                        return round(max(valid), 1)
            except Exception:
                pass
        return None

    def _read_load_average(self) -> list[float]:
        """Return [1m, 5m, 15m] load averages, degrading gracefully on Windows."""
        try:
            load1, load5, load15 = os.getloadavg()
            return [round(load1, 2), round(load5, 2), round(load15, 2)]
        except (AttributeError, OSError):
            try:
                load1, load5, load15 = psutil.getloadavg()
                return [round(load1, 2), round(load5, 2), round(load15, 2)]
            except Exception:
                return [0.0, 0.0, 0.0]

    def _read_network_rates(self) -> tuple[float, float, int, int]:
        """Compute RX/TX bytes per second based on delta since last reading."""
        now = time.monotonic()
        counters = psutil.net_io_counters()
        rx_total = int(counters.bytes_recv) if counters else 0
        tx_total = int(counters.bytes_sent) if counters else 0

        if self._last_net_ts is None:
            self._last_net_ts = now
            self._last_net_rx = rx_total
            self._last_net_tx = tx_total
            return 0.0, 0.0, rx_total, tx_total

        elapsed = max(now - self._last_net_ts, 0.05)
        rx_rate = max(0.0, (rx_total - self._last_net_rx) / elapsed)
        tx_rate = max(0.0, (tx_total - self._last_net_tx) / elapsed)

        self._last_net_ts = now
        self._last_net_rx = rx_total
        self._last_net_tx = tx_total
        return round(rx_rate, 1), round(tx_rate, 1), rx_total, tx_total

    def collect(self) -> dict[str, Any]:
        """Capture a point-in-time snapshot of host hardware telemetry."""
        # Re-sync PROCFS_PATH if env changed at runtime (e.g. tests)
        psutil.PROCFS_PATH = os.getenv("HOST_PROC", "/proc")

        cpu_per_core = [round(v, 1) for v in psutil.cpu_percent(interval=None, percpu=True)]
        cpu_total = (
            round(sum(cpu_per_core) / len(cpu_per_core), 1)
            if cpu_per_core
            else round(psutil.cpu_percent(interval=None), 1)
        )

        mem = psutil.virtual_memory()
        disk_path = "/" if os.name != "nt" else Path.cwd().anchor or "C:\\"
        disk = psutil.disk_usage(disk_path)

        boot_time = psutil.boot_time()
        uptime_sec = max(0, int(time.time() - boot_time))
        rx_bps, tx_bps, rx_total, tx_total = self._read_network_rates()
        temp_c = self._read_cpu_temp_c()
        load_avg = self._read_load_average()

        return {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "hostname": socket.gethostname(),
            "platform": f"{platform.system()} {platform.release()}",
            "cpu_pct": cpu_total,
            "cpu_per_core": cpu_per_core,
            "cpu_count": len(cpu_per_core) or (os.cpu_count() or 1),
            "ram_pct": round(mem.percent, 1),
            "ram_used_bytes": int(mem.used),
            "ram_total_bytes": int(mem.total),
            "disk_pct": round(disk.percent, 1),
            "disk_used_bytes": int(disk.used),
            "disk_total_bytes": int(disk.total),
            "load_avg": load_avg,
            "temp_c": temp_c,
            "net_rx_bps": rx_bps,
            "net_tx_bps": tx_bps,
            "net_rx_total": rx_total,
            "net_tx_total": tx_total,
            "uptime_sec": uptime_sec,
            "uptime_hours": round(uptime_sec / 3600.0, 1),
        }


host_metrics_collector = HostMetricsCollector()
