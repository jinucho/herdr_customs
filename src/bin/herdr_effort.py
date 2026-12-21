"""Translate role settings to and from native CLI arguments."""
import json
import os
from pathlib import Path
import re


LEVELS = ('minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'none')
AGY = re.compile(r'(gemini-\d+(?:\.\d+)*-(?:neon|hydrogen))(?:-(low|medium|high|xhigh|max))?')


def claude_levels():
    documented = ['low', 'medium', 'high', 'xhigh', 'max']
    levels = {slug: documented for slug in ('claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5')}
    root = Path(os.environ.get('CLAUDE_CONFIG_DIR') or Path.home()/'.claude')/'cache/model-catalog'
    for path in sorted(root.glob('*-cc.json'), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            rows = json.loads(path.read_bytes())['catalog']['config']['models']
            for row in rows:
                options = row.get('thinking', {}).get('effort_options')
                if isinstance(options, list):
                    levels[row['id']] = [item['id'] for item in options if item.get('id') in LEVELS]
            break
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            continue
    return levels


def unpack(argv, model):
    """Strip only effort switches, retaining other options and their order."""
    variant = AGY.fullmatch(model)
    base = variant[1] if variant else model
    level = (variant[2] if variant else None) or 'default'
    clean = []
    i = 0
    while i < len(argv):
        arg = argv[i]
        value = argv[i+1] if i+1 < len(argv) else ''
        if arg == '--effort' and value:
            level = value
            i += 2
        elif arg.startswith('--effort='):
            level = arg.partition('=')[2]
            i += 1
        elif arg in ('-c', '--config') and value.partition('=')[0].strip() == 'model_reasoning_effort':
            level = value.partition('=')[2].strip().strip('"\'')
            i += 2
        else:
            clean.append(arg)
            i += 1
    return base, level, clean


def flags(provider, effort):
    if effort == 'default':
        return []
    if provider == 'codex':
        return ['-c', 'model_reasoning_effort=' + json.dumps(effort)]
    return ['--effort', effort]


def role_command(role, provider, cli, model, fresh):
    """Rebuild host-specific defaults without importing another host's CLI arguments."""
    checking = role in ('planner', 'architect', 'reviewer')
    if provider == 'agy':
        return [cli, '--model', model] + (['--mode', 'plan'] if checking else [])
    if provider == 'claude':
        return [cli, '--model', model, '--name', f'herdr-{role}'] + (['--permission-mode', 'plan'] if checking else [])
    if provider == 'codex':
        return [cli, *fresh, '--model', model, '--sandbox', 'read-only' if checking else 'workspace-write',
                '--ask-for-approval', 'on-request']
    raise ValueError('지원하지 않는 CLI입니다.')
