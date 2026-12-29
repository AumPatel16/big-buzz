#!/usr/bin/env python3
"""Run this after changing any file of the game, before uploading it.

It writes a new version mark into index.html and play.html, so browsers fetch the changed files
at once and phones with an older copy refresh themselves. Use --check to only look."""
import hashlib, pathlib, re, sys
HERE = pathlib.Path(__file__).resolve().parent
PAGES = ['index.html', 'play.html']
bare = lambda text: re.sub(r'(<meta name="build" content=")[^"]*', r'\1', re.sub(r'\?v=\w+', '', text))
h = hashlib.sha256()
for f in sorted(HERE.glob('*')):
    if f.suffix in ('.js', '.css', '.svg', '.html') or f.name == 'questions.txt': h.update(bare(f.read_text(encoding='utf-8')).encode())
mark, stale = h.hexdigest()[:8], []
for page in PAGES:
    f = HERE / page; old = f.read_text(encoding='utf-8'); new = bare(old).replace('<meta name="build" content="', '<meta name="build" content="' + mark)
    new = re.sub(r'((?:src|href)="[a-z]+\.(?:js|css|svg))"', r'\1?v=%s"' % mark, new)
    if new != old:
        stale.append(page)
        if '--check' not in sys.argv: f.write_text(new, encoding='utf-8')
print('Version %s. %s' % (mark, 'Nothing to do.' if not stale else ('Out of date: ' if '--check' in sys.argv else 'Updated ') + ', '.join(stale)))
sys.exit(bool(stale) and '--check' in sys.argv)
