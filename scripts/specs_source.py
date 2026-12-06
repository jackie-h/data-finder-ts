"""Where the language neutral specs are: the `data-finder-specs` package, which is data only (an sdist with no Python in it).

It has the same version as data-finder, so the version installed says which to use. The sdist is downloaded from PyPI the first time, its
hash checked against the one PyPI gives, and unpacked into `.specs/` (ignored): `.specs/specs` holds the files of the version in
`.specs/VERSION` (the SQL of an engine, `.specs/sql/<engine>`, has its own marker), and is made again when the installed data-finder is of another.

    specs_dir()      the `specs` folder: models/, mappings/, data/ and a folder for each suite
    mappings_dir(), models_dir(), data_dir()    its folders of Markdown mappings and models, and of CSV rows
    sql_dir(engine)  the `specs` folder of the SQL an engine is sent (`data-finder-specs-sql-<engine>`, an sdist of its own): a `.sql` for each spec
"""
import hashlib
import json
import shutil
import tarfile
import time
import urllib.request
from importlib.metadata import version
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / '.specs'


def specs_version() -> str:
    return version('data-finder')


def _fetch(url: str, attempts: int = 4) -> bytes:
    """The bytes of a URL, tried again a few times: a download that is cut off is not a reason to fail a build."""
    for attempt in range(attempts):
        try:
            with urllib.request.urlopen(url, timeout=60) as response:
                return response.read()
        except OSError:   # a URLError and a timeout are both OSErrors
            if attempt == attempts - 1:
                raise
            time.sleep(2 ** attempt)
    raise AssertionError('unreachable')


def _unpack(package: str, wanted: str, target: Path, marker: Path) -> Path:
    """The `specs` folder of the sdist of `package` at `wanted`, downloaded into `target` (a folder of `.specs/`) if it is not there yet."""
    if target.is_dir() and marker.is_file() and marker.read_text().strip() == wanted:
        return target
    files = json.loads(_fetch(f'https://pypi.org/pypi/{package}/{wanted}/json'))['urls']
    (sdist,) = [f for f in files if f['packagetype'] == 'sdist']
    CACHE.mkdir(exist_ok=True)
    archive = CACHE / sdist['filename']
    archive.write_bytes(_fetch(sdist['url']))
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if digest != sdist['digests']['sha256']:
        archive.unlink()
        raise RuntimeError(f"{sdist['filename']} does not match the sha256 PyPI gives for it")
    unpacked = CACHE / f"{package.replace('-', '_')}-{wanted}"
    shutil.rmtree(unpacked, ignore_errors=True)
    shutil.rmtree(target, ignore_errors=True)
    with tarfile.open(archive) as tar:
        tar.extractall(CACHE, filter='data')
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(unpacked / 'specs'), target)
    shutil.rmtree(unpacked)
    archive.unlink()
    marker.write_text(wanted + '\n')
    return target


def specs_dir() -> Path:
    """The `specs` folder of the data-finder-specs sdist of the installed data-finder's version, downloaded if it is not here yet."""
    return _unpack('data-finder-specs', specs_version(), CACHE / 'specs', CACHE / 'VERSION')


def sql_dir(engine: str) -> Path:
    """The `specs` folder of the SQL that data-finder sends to `engine` (the data-finder-specs-sql-<engine> sdist): `<suite>/<group>/<name>.sql`
    is the SQL of the spec at that path in `specs_dir()`, and `<suite>/schema.sql` makes the suite's tables in the engine's spelling."""
    return _unpack(f'data-finder-specs-sql-{engine}', specs_version(), CACHE / 'sql' / engine, CACHE / 'sql' / f'{engine}.VERSION')


def mappings_dir() -> Path:
    return specs_dir() / 'mappings'


def models_dir() -> Path:
    return specs_dir() / 'models'


def data_dir() -> Path:
    return specs_dir() / 'data'


if __name__ == '__main__':
    print(specs_dir())
    sql_dir('duckdb')
    sql_dir('spark')
