"""Build the portable offline Skill from the same sources used by the app."""
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
output = root / 'skills/chemthistry.zip'
codec = root / 'python/pydfig'
# Older app branches ship pydfig 0.3. Keep the portable codec when rebuilding there.
portable = {}
if not (codec / 'pydfig/text.py').exists():
    with ZipFile(output) as previous:
        portable = {n: previous.read(n) for n in previous.namelist()
                    if n.startswith('chemthistry/python/pydfig/') and '..' not in Path(n).parts}
    if 'chemthistry/python/pydfig/pydfig/text.py' not in portable:
        raise RuntimeError('The Skill requires a pydfig codec with INFO/DATA support')
with ZipFile(output, 'w', compression=ZIP_DEFLATED) as bundle:
    instructions = (root / 'skills/chemthistry/SKILL.md').read_text(encoding='utf-8')
    instructions = instructions.replace('the ChemThisTry repository root', 'the unpacked Skill folder')
    instructions = instructions.replace("Locate the repository via the skill's ../../ directory or CHEMTHISTRY_ROOT.",
                                        "Use the directory containing this SKILL.md.")
    instructions = instructions.replace('From the repository root', 'From the unpacked Skill folder')
    bundle.writestr('chemthistry/SKILL.md', instructions)
    files = [root / 'LICENSE', root / 'mcp/chemthistry-mcp.mjs']
    if portable:
        for name, data in portable.items():
            bundle.writestr(name, data)
    else:
        files.extend([codec / 'LICENSE', *sorted((codec / 'pydfig').glob('*.py')),
                      *sorted((codec / 'pydfig/schema').glob('*.json'))])
    for file in files:
        bundle.write(file, 'chemthistry/' + file.relative_to(root).as_posix())
print(output)

# Portable desktop plugin. Keep tool code next to SKILL.md for CLI fallback.
plugin = output.with_name('chemthistry-desktop.zip')
manifest = {
    '$schema': 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    'name': 'chemthistry',
    'version': '1.0.0',
    'description': 'Read and edit local ChemThisTry projects and inspect scientific figure data.',
}
servers = {
    '$schema': 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    'mcpServers': {
        'chemthistry': {
            'type': 'stdio', 'command': 'node',
            'args': ['${PLUGIN_ROOT}/skills/chemthistry/mcp/chemthistry-mcp.mjs'],
            'cwd': '${PLUGIN_ROOT}',
        }
    },
}
with ZipFile(output) as source, ZipFile(plugin, 'w', compression=ZIP_DEFLATED) as bundle:
    bundle.writestr('plugin.json', json.dumps(manifest, indent=2))
    bundle.writestr('mcp.json', json.dumps(servers, indent=2))
    for name in source.namelist():
        bundle.writestr('skills/' + name, source.read(name))
print(plugin)
