"""A desktop device driven from another test: device.py <root> <command> [arguments]. Prints its items as json. Fake data only."""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from core.store import Library  # noqa: E402
from core.sync import Sync  # noqa: E402

FAST = dict(time_cost=2, memory_cost_kib=8192, parallelism=1)


def main(root, master, command, *args):
    folder = os.path.join(root, "vault")
    os.makedirs(folder, exist_ok=True)
    library = Library(folder, kdf=FAST)
    sync = Sync(library, os.path.join(root, "config"))
    out = {}
    if command == "restore":
        sync.find(*args)
        sync.restore(master)
    else:
        (library.unlock if library.status() == "locked" else library.setup)(master)
        if command == "create":
            sync.connect(*args, create=True)
        elif command == "add":
            library.save_item(args[0], {"title": args[1]})
        elif command == "rename":
            library.rename_folder(*args)
        elif command == "delete":
            library.delete_folder(*args)
        elif command == "replace":
            out["phrase"], out["oldDeleted"] = sync.replace_phrase(args[0], master)
    out["status"] = sync.run()["status"]
    out["folders"] = {f["name"]: sorted(i["title"] for i in library.items() if i["file"] == f["file"]) for f in library.folders()}
    print(json.dumps(out))


if __name__ == "__main__":
    main(*sys.argv[1:])
