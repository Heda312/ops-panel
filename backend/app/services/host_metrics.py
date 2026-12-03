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

    @staticmethod
    def _parse_temp_celsius(raw: str) -> float | None:
        """Parse sysfs temperature string (millidegrees or degrees) into valid Celsius."""
        try:
            val = float(raw.strip())
        except ValueError:
            return None
        celsius = val / 1000.0 if val > 200 else val
        if 0.0 < celsius < 130.0:
            return celsius
        return None

    def _read_hwmon_cpu_temp(self, host_sys: Path) -> float | None:
        """Read CPU temperature from HOST_SYS/class/hwmon CPU drivers (coretemp, k10temp, etc.)."""
        hwmon_dir = host_sys / "class" / "hwmon"
        if not hwmon_dir.is_dir():
            return None

        cpu_drivers = {"coretemp", "k10temp", "zenpower", "cpu_thermal", "soc_thermal", "fam15h_power"}
        package_temps: list[float] = []
        all_cpu_temps: list[float] = []

        try:
            hwmon_entries = sorted(hwmon_dir.glob("hwmon*"))
        except OSError:
            return None

        for hwmon in hwmon_entries:
            name_file = hwmon / "name"
            try:
                driver_name = (
                    name_file.read_text(encoding="utf-8").strip().lower()
                    if name_file.is_file()
                    else ""
                )
            except OSError:
                continue
            if driver_name not in cpu_drivers:
                continue

            try:
                temp_inputs = sorted(hwmon.glob("temp*_input"))
            except OSError:
                continue

            for temp_file in temp_inputs:
                try:
                    celsius = self._parse_temp_celsius(temp_file.read_text(encoding="utf-8"))
                except OSError:
                    continue
                if celsius is None:
                    continue

                label_name = temp_file.name.replace("_input", "_label")
                label_file = hwmon / label_name
                label = ""
                try:
                    if label_file.is_file():
                        label = label_file.read_text(encoding="utf-8").strip().lower()
                except OSError:
                    pass

                if any(k in label for k in ("package", "tctl", "tdie", "cpu")):
                    package_temps.append(celsius)
                else:
                    all_cpu_temps.append(celsius)

        if package_temps:
            return round(max(package_temps), 1)
        if all_cpu_temps:
            return round(max(all_cpu_temps), 1)
        return None

    def _read_thermal_zone_temp(self, host_sys: Path) -> float | None:
        """Read temperature from HOST_SYS/class/thermal prioritizing CPU zones over acpitz."""
        thermal_dir = host_sys / "class" / "thermal"
        if not thermal_dir.is_dir():
            return None

        cpu_zone_temps: list[float] = []
        acpi_temps: list[float] = []
        other_temps: list[float] = []
        cpu_zone_keywords = (
            "x86_pkg",
            "coretemp",
            "k10temp",
            "cpu_thermal",
            "cpu-thermal",
            "soc_thermal",
            "soc-thermal",
            "tcpu",
            "cpu",
        )

        try:
            zones = sorted(thermal_dir.glob("thermal_zone*"))
        except OSError:
            return None

        for zone in zones:
            temp_file = zone / "temp"
            if not temp_file.is_file():
                continue
            try:
                celsius = self._parse_temp_celsius(temp_file.read_text(encoding="utf-8"))
            except OSError:
                continue
            if celsius is None:
                continue

            type_file = zone / "type"
            try:
                zone_type = (
                    type_file.read_text(encoding="utf-8").strip().lower()
                    if type_file.is_file()
                    else ""
                )
            except OSError:
                zone_type = ""

            if any(k in zone_type for k in cpu_zone_keywords):
                cpu_zone_temps.append(celsius)
            elif "acpitz" in zone_type:
                acpi_temps.append(celsius)
            else:
                other_temps.append(celsius)

        for bucket in (cpu_zone_temps, acpi_temps, other_temps):
            if bucket:
                return round(max(bucket), 1)
        return None

    def _read_cpu_temp_c(self) -> float | None:
        """Read host CPU temperature prioritizing hwmon CPU package, then thermal_zone CPU, then psutil."""
        host_sys = Path(os.getenv("HOST_SYS", "/sys"))

        hwmon_temp = self._read_hwmon_cpu_temp(host_sys)
        if hwmon_temp is not None:
            return hwmon_temp

        zone_temp = self._read_thermal_zone_temp(host_sys)
        if zone_temp is not None:
            return zone_temp

        if hasattr(psutil, "sensors_temperatures"):
            try:
                sensor_map = psutil.sensors_temperatures() or {}
                for key in ("coretemp", "k10temp", "zenpower", "cpu_thermal"):
                    entries = sensor_map.get(key)
                    if entries:
                        pkg_valid = [
                            e.current
                            for e in entries
                            if e.current
                            and 0 < e.current < 130
                            and any(k in (e.label or "").lower() for k in ("package", "tctl", "tdie"))
                        ]
                        if pkg_valid:
                            return round(max(pkg_valid), 1)
                        valid = [e.current for e in entries if e.current and 0 < e.current < 130]
                        if valid:
                            return round(max(valid), 1)

                acpi_entries = sensor_map.get("acpitz")
                if acpi_entries:
                    valid = [e.current for e in acpi_entries if e.current and 0 < e.current < 130]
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
