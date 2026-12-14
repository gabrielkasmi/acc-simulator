"""Configuration: reads config.toml (repo root, or --config) and resolves every path.

Used by sources/download.py and by the pipeline. Paths under [inputs] are relative to [paths].sources unless absolute;
other relative paths are relative to the config file itself.
"""
import math
import os
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULT = ROOT / 'config.toml'


class Config(dict):
    """The parsed TOML (a dict of sections) plus resolved paths."""

    def __init__(self, path):
        self.path = Path(path).resolve()
        with open(self.path, 'rb') as f:
            super().__init__(tomllib.load(f))
        base = self.path.parent
        rel = lambda p: Path(p) if os.path.isabs(p) else (base / p)
        self.sources = rel(self['paths']['sources']).resolve()
        self.work = rel(self['paths']['work']).resolve()
        self.frontend_data = rel(self['paths']['frontend_data']).resolve()
        self.inputs = {k: (Path(v) if os.path.isabs(v) else self.sources / v) for k, v in self['inputs'].items()}

    def input(self, key, must_exist=True):
        p = self.inputs[key]
        if must_exist and not p.exists():
            sys.exit(f'Missing input "{key}": {p}\n  → run `python3 sources/download.py` (or unzip the data archive into '
                     f'{self.sources}), or point [inputs].{key} in {self.path.name} to the file.')
        return p

    def in_scope(self, dep):
        deps = self['scope'].get('departments') or []
        return not deps or dep in deps


def load(argv=None):
    """Config from --config <file> in argv, else the repo's config.toml."""
    argv = sys.argv if argv is None else argv
    path = DEFAULT
    if '--config' in argv:
        path = Path(argv[argv.index('--config') + 1])
    return Config(path)


def cell_key(lat, lon, grid):
    """The weather cell of a point: centre of the grid cell holding it (rounded to 3 decimals first).
    Must stay identical to yearPt() in frontend/js/pv.js."""
    f = lambda v: round(math.floor(round(v, 3) / grid + 0.5) * grid, 2)
    return (f(lat), f(lon))


def cell_file(cfg, la, lo):
    return cfg.inputs['weather_dir'] / f'{la}_{lo}.json'
