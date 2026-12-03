"""Host hardware telemetry via psutil with Linux /host/proc and /host/sys support."""

from __future__ import annotations

import ipaddress
import os
import platform
import socket
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import psutil

from app.config import get_settings

# Always bind psutil PROCFS_PATH to HOST_PROC for accurate host metrics inside Docker
psutil.PROCFS_PATH = os.getenv("HOST_PROC", "/proc")

_IGNORED_IFACE_PREFIXES = (
    "lo",
    "docker",
    "br-",
    "veth",
    "virbr",
    "cni",
    "flannel",
    "podman",
    "kube",
    "lxc",
    "lxd",
    "incus",
    "cali",
)
_PREFERRED_LAN_PREFIXES = ("eth", "eno", "enp", "ens", "enx", "wlan", "wlp", "wlo", "en")
_OVERLAY_PREFIXES = ("tailscale", "wg", "tun", "tap", "zt")
_PLACEHOLDER_DMI_VALUES = {
    "",
    "to be filled by o.e.m.",
    "default string",
    "system product name",
    "not specified",
    "none",
    "unknown",
}


def _classify_ipv4_interface(iface: str, ip_str: str) -> tuple[int, str] | None:
    """Rank an IPv4 interface address for automatic host LAN IP discovery (lower score is better)."""
    try:
        addr = ipaddress.IPv4Address(ip_str)
    except ValueError:
        return None
    if addr.is_loopback or addr.is_link_local or addr.is_unspecified or addr.is_multicast:
        return None

    lower = iface.lower()
    if any(lower.startswith(prefix) for prefix in _IGNORED_IFACE_PREFIXES):
        return None

    is_overlay = any(lower.startswith(prefix) for prefix in _OVERLAY_PREFIXES)
    is_lan_iface = any(lower.startswith(prefix) for prefix in _PREFERRED_LAN_PREFIXES)

    if is_lan_iface and addr.is_private:
        return (0, ip_str)
    if not is_overlay and addr.is_private:
        return (1, ip_str)
    if is_lan_iface:
        return (2, ip_str)
    if is_overlay:
        return (3, ip_str)
    return (4, ip_str)


def detect_host_ips() -> list[dict[str, str]]:
    """Return active non-loopback, non-container-bridge IPv4 addresses on this host."""
    candidates: list[tuple[int, str, str]] = []
    try:
        addrs = psutil.net_if_addrs()
        stats = psutil.net_if_stats()
    except Exception:
        return []

    for iface, addr_list in addrs.items():
        if iface in stats and not stats[iface].isup:
            continue
        for entry in addr_list:
            if entry.family != socket.AF_INET:
                continue
            ranked = _classify_ipv4_interface(iface, entry.address)
            if ranked is not None:
                score, ip_str = ranked
                candidates.append((score, iface, ip_str))

    candidates.sort(key=lambda item: (item[0], item[1], item[2]))
    seen: set[str] = set()
    result: list[dict[str, str]] = []
    for _score, iface, ip_str in candidates:
        if ip_str in seen:
            continue
        seen.add(ip_str)
        result.append({"interface": iface, "ip": ip_str})
    return result


def detect_lan_ip() -> str:
    """Auto-detect the host's primary LAN IPv4 address (ignoring loopback and Docker bridges)."""
    detected = detect_host_ips()
    if detected:
        return detected[0]["ip"]

    # Fallback: probe default outbound route without sending packets
    sock: socket.socket | None = None
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(0.5)
        sock.connect(("1.1.1.1", 80))
        ip_str = sock.getsockname()[0]
        if ip_str and not ip_str.startswith("127."):
            return ip_str
    except OSError:
        pass
    finally:
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass
    return "127.0.0.1"


def resolve_effective_lan_ip() -> str:
    """Return configured LAN_IP if explicitly set, or auto-detect the current host's LAN IP."""
    configured = (get_settings().lan_ip or "").strip()
    if configured and configured.lower() != "auto":
        return configured
    return detect_lan_ip()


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

    def _read_device_metadata(self) -> tuple[str | None, str | None]:
        """Read host hardware model and CPU model from HOST_SYS/HOST_PROC without extra mounts."""
        host_sys = Path(os.getenv("HOST_SYS", "/sys"))
        host_proc = Path(os.getenv("HOST_PROC", "/proc"))

        device_model: str | None = None
        for rel_path in (
            host_sys / "devices" / "virtual" / "dmi" / "id" / "product_name",
            host_sys / "devices" / "virtual" / "dmi" / "id" / "board_name",
            host_proc / "device-tree" / "model",
        ):
            try:
                if rel_path.is_file():
                    raw = rel_path.read_text(encoding="utf-8", errors="ignore").replace("\x00", "").strip()
                    if raw.lower() not in _PLACEHOLDER_DMI_VALUES:
                        device_model = raw
                        break
            except OSError:
                continue

        cpu_model: str | None = None
        cpuinfo = host_proc / "cpuinfo"
        try:
            if cpuinfo.is_file():
                fallback_hw: str | None = None
                for line in cpuinfo.read_text(encoding="utf-8", errors="ignore").splitlines():
                    if ":" not in line:
                        continue
                    key, val = line.split(":", 1)
                    k = key.strip().lower()
                    cleaned_val = val.strip()
                    if not cleaned_val:
                        continue
                    if k == "model name":
                        cpu_model = cleaned_val
                        break
                    if k == "hardware" and fallback_hw is None:
                        fallback_hw = cleaned_val
                if cpu_model is None and fallback_hw is not None:
                    cpu_model = fallback_hw
        except OSError:
            pass

        return device_model, cpu_model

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
        device_model, cpu_model = self._read_device_metadata()
        detected_ips = detect_host_ips()
        lan_ip = resolve_effective_lan_ip()

        return {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "hostname": socket.gethostname(),
            "platform": f"{platform.system()} {platform.release()}",
            "arch": platform.machine(),
            "device_model": device_model,
            "cpu_model": cpu_model,
            "lan_ip": lan_ip,
            "detected_ips": detected_ips,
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
