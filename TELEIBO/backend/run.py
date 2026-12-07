"""Run the TELEIBO API server.

    python run.py            # http://127.0.0.1:8000
    python run.py --reload   # development
"""
import sys

import uvicorn

if __name__ == "__main__":
    reload = "--reload" in sys.argv
    uvicorn.run(
        "app.main:app",
        host="0.0.0.0",
        port=8000,
        reload=reload,
        proxy_headers=True,
        forwarded_allow_ips="*",
    )
