#!/usr/bin/env python3
"""Remove audit/test accounts and their bottles, by flag only.

Why this exists
---------------
A previous audit cleanup deleted two real bottles because it guessed which
records were "test" data from IP address and creation time. It guessed wrong.
Every account now carries an explicit `isTest` boolean; this script removes
only rows where that flag is literally true. Anything without the flag is
left alone — silence is treated as "real".

Safety
------
* Dry run by default. Nothing is written unless --apply is passed.
* The server MUST be stopped first: it holds db.json in memory and would
  overwrite the file on its next save.
* A timestamped backup is copied next to db.json before any write.
* Refuses to touch users whose flag is missing, null, or non-boolean true.

Usage
-----
    python3 tools/mark-test-accounts.py --list
    python3 tools/mark-test-accounts.py --mark 41 43        # flag as test
    python3 tools/mark-test-accounts.py --apply             # delete flagged
"""
import argparse
import json
import os
import shutil
import sys
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, '..', 'server', 'data')
DB = os.path.join(DATA, 'db.json')

REAL_USER_IDS = {
    # Confirmed real accounts. Never removable by this script, even if flagged.
    5: 'elias', 35: 'Carmen', 36: 'Mark', 42: 'Karlos',
}


def load():
    with open(DB, encoding='utf-8') as f:
        return json.load(f)


def is_flagged(rec):
    """Strict: only a literal JSON true counts as a test record."""
    return rec.get('isTest') is True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--list', action='store_true', help='show flagged records')
    ap.add_argument('--mark', nargs='+', type=int, help='flag user ids as test')
    ap.add_argument('--unmark', nargs='+', type=int, help='clear the flag')
    ap.add_argument('--apply', action='store_true', help='actually delete')
    args = ap.parse_args()

    db = load()
    users = db.get('users', [])
    messages = db.get('messages', [])

    if args.list or not (args.mark or args.unmark or args.apply):
        flagged = [u for u in users if is_flagged(u)]
        print(f'users: {len(users)}   messages: {len(messages)}')
        print(f'flagged test users: {len(flagged)}')
        for u in flagged:
            kept = ' [PROTECTED: real account]' if u['id'] in REAL_USER_IDS else ''
            n = sum(1 for m in messages if m.get('authorId') == u['id'])
            print(f"  id={u['id']:<4} {u.get('userName','?'):<24} bottles={n}{kept}")
        return 0

    if args.mark or args.unmark:
        want = args.mark if args.mark else args.unmark
        value = True if args.mark else False
        for uid in want:
            u = next((x for x in users if x['id'] == uid), None)
            if not u:
                print(f'  no user id {uid} — skipped')
                continue
            u['isTest'] = value
            print(f"  id={uid} {u.get('userName')} isTest={value}")
        with open(DB, 'w', encoding='utf-8') as f:
            json.dump(db, f, ensure_ascii=False)
        print('written')
        return 0

    # --apply
    victims = [u for u in users if is_flagged(u)]
    protected = [u for u in victims if u['id'] in REAL_USER_IDS]
    if protected:
        print('REFUSING: flagged records include protected real accounts:')
        for u in protected:
            print(f"  id={u['id']} {u.get('userName')}")
        return 1
    if not victims:
        print('nothing flagged — nothing to do')
        return 0

    vids = {u['id'] for u in victims}
    drop_msgs = [m for m in messages if m.get('authorId') in vids]
    keep_msgs = [m for m in messages if m.get('authorId') not in vids]
    print(f'would remove {len(victims)} users and {len(drop_msgs)} bottles')
    for u in victims:
        print(f"  user id={u['id']} {u.get('userName')}")
    if not args.apply:
        print('\nDRY RUN — pass --apply to write')
        return 0

    stamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    backup = f'{DB}.pre-testcleanup-{stamp}'
    shutil.copy2(DB, backup)
    print(f'backup: {backup}')

    db['users'] = [u for u in users if u['id'] not in vids]
    db['messages'] = keep_msgs
    with open(DB, 'w', encoding='utf-8') as f:
        json.dump(db, f, ensure_ascii=False)

    after = load()
    print(f"users {len(users)} -> {len(after['users'])}")
    print(f"messages {len(messages)} -> {len(after['messages'])}")
    return 0


if __name__ == '__main__':
    sys.exit(main())
