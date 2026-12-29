"""PyInstaller entry point for the packaged backend (same as `python -m api`), plus `aro-backend keygen ...`,
which the VPS setup script uses on PCs without the project folder."""

import sys

if __name__ == "__main__":
    if sys.argv[1:2] == ["keygen"]:
        from tunnel.keygen import main
        sys.exit(main(sys.argv[2:]))
    from api.__main__ import main
    sys.exit(main())
