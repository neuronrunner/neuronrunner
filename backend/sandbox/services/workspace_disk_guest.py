"""Stdlib-only VM filesystem operations with project and symlink confinement."""
import base64
import io
import json
import os
from pathlib import Path
import shutil
import stat
import sys
import tempfile
import zipfile

WORKSPACE_ROOT = Path('/workspace')


def operate(request):
    root = Path(request['root']).resolve()
    workspace = WORKSPACE_ROOT.resolve()
    if not root.is_relative_to(workspace):
        raise ValueError('Project directory is outside /workspace')
    root.mkdir(parents=True, exist_ok=True)

    def target(relative):
        path = (root / relative).resolve()
        if not path.is_relative_to(root):
            raise ValueError('Path is outside the project directory')
        return path

    def entry(relative):
        # Resolve only the parent so the final component (possibly a symlink)
        # is operated on itself rather than on whatever it points to.
        if not relative:
            return root
        lexical = root / relative
        path = target(lexical.parent.relative_to(root)) / lexical.name
        if not path.parent.is_relative_to(root):
            raise ValueError('Path is outside the project directory')
        return path

    action = request['action']
    path = entry(request['path']) if action in ('remove', 'rename') else target(request['path'])
    action = request['action']
    if action == 'list':
        entries = [{'path': '/workspace', 'is_dir': True, 'size': 0, 'mtime': int(root.stat().st_mtime)}]
        for current, dirs, files in os.walk(root, followlinks=False):
            for name in sorted(dirs + files):
                item = Path(current) / name
                if not item.resolve().is_relative_to(root):
                    continue
                try:
                    file_stat = item.stat()
                except FileNotFoundError:
                    continue
                entries.append({'path': '/workspace/' + item.relative_to(root).as_posix(),
                                'is_dir': item.is_dir(), 'size': 0 if item.is_dir() else file_stat.st_size,
                                'mtime': int(file_stat.st_mtime)})
                if len(entries) >= 20000:
                    return {'entries': sorted(entries, key=lambda item: item['path'])}
            dirs[:] = [name for name in dirs if name not in {'.git', 'node_modules', '.venv', '__pycache__', '.next'}
                       and not (Path(current) / name).is_symlink()]
        return {'entries': sorted(entries, key=lambda item: item['path'])}
    if action == 'read':
        if not path.is_file():
            return {}
        if path.stat().st_size > 100 * 1024 * 1024:
            raise ValueError('This file is too large to read through the workspace API')
        return {'data': base64.b64encode(path.read_bytes()).decode()}
    if action == 'download':
        max_bytes = 100 * 1024 * 1024
        max_files = 15000
        if not path.exists():
            raise ValueError('File or folder not found')
        if path.is_file():
            if path.stat().st_size > max_bytes:
                raise ValueError('This file is too large to download (100 MB limit)')
            return {
                'kind': 'file',
                'filename': path.name or 'download',
                'data': base64.b64encode(path.read_bytes()).decode(),
            }
        if path.is_dir():
            skip_dirs = {'.git', 'node_modules', '.venv', 'venv', '__pycache__', '.next', '.cache'}
            buf = io.BytesIO()
            total_uncompressed = 0
            file_count = 0
            base_name = path.name or 'workspace'
            with zipfile.ZipFile(buf, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
                for current, dirs, files in os.walk(path, followlinks=False):
                    cur_path = Path(current)
                    dirs[:] = sorted(
                        d for d in dirs
                        if d not in skip_dirs and not (cur_path / d).is_symlink()
                    )
                    rel_dir = cur_path.relative_to(path)
                    if not dirs and not files and rel_dir != Path('.'):
                        zf.writestr(f'{rel_dir.as_posix()}/', b'')
                    for fname in sorted(files):
                        item = cur_path / fname
                        if item.is_symlink():
                            continue
                        try:
                            resolved_item = item.resolve()
                            if not resolved_item.is_relative_to(root):
                                continue
                            st = item.stat()
                        except OSError:
                            continue
                        file_count += 1
                        total_uncompressed += st.st_size
                        if file_count > max_files or total_uncompressed > max_bytes * 2:
                            raise ValueError('This folder is too large to download as a ZIP archive')
                        arcname = item.relative_to(path).as_posix()
                        zf.write(item, arcname)
                        if buf.tell() > max_bytes:
                            raise ValueError('Archive exceeds the 100 MB download limit')
            return {
                'kind': 'zip',
                'filename': f'{base_name}.zip',
                'data': base64.b64encode(buf.getvalue()).decode(),
            }
        raise ValueError('Unsupported file type')
    if action == 'write':
        if request.get('exclusive') and (path.exists() or path.is_symlink()):
            raise ValueError('A file or folder with this name already exists')
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, temporary = tempfile.mkstemp(dir=path.parent, prefix='.nr-write-')
        try:
            with os.fdopen(fd, 'wb') as stream:
                shutil.copyfileobj(sys.stdin.buffer, stream)
            os.chmod(temporary, stat.S_IMODE(path.stat().st_mode) if path.exists() else 0o644)
            os.replace(temporary, path)
        finally:
            Path(temporary).unlink(missing_ok=True)
    elif action == 'mkdir':
        path.mkdir(parents=True, exist_ok=True)
    elif action == 'remove':
        if path == root:
            raise ValueError('The workspace root cannot be deleted')
        if path.is_symlink():
            path.unlink()
        elif path.is_dir():
            shutil.rmtree(path)
        else:
            path.unlink(missing_ok=True)
    elif action == 'rename':
        destination = entry(request['new_path'])
        if path == root or destination == root:
            raise ValueError('The workspace root cannot be renamed or replaced')
        if destination.exists() or destination.is_symlink():
            raise ValueError('The destination already exists')
        destination.parent.mkdir(parents=True, exist_ok=True)
        path.rename(destination)
    else:
        raise ValueError('Unknown workspace disk operation')
    return {'success': True}


if __name__ == '__main__':
    try:
        print(json.dumps(operate(json.loads(sys.argv[1]))))
    except (ValueError, OSError) as exc:
        print(json.dumps({'error': str(exc)}))
