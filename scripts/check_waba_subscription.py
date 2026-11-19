#!/usr/bin/env python3
"""
Check and Subscribe Meta WhatsApp Business Account (WABA) to App Webhooks
Usage:
    python check_waba_subscription.py --waba-id <WABA_ID> --token <SYSTEM_USER_PERMANENT_TOKEN> [--api-version v23.0]
"""

import sys
import argparse
import json
import urllib.request
import urllib.error

def make_request(url, method="GET", token=None):
    req = urllib.request.Request(url, method=method)
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req) as resp:
            data = resp.read().decode("utf-8")
            return json.loads(data)
    except urllib.error.HTTPError as e:
        error_body = e.read().decode("utf-8")
        print(f"[-] HTTP Error {e.code}: {e.reason}")
        print(f"[-] Body: {error_body}")
        sys.exit(1)
    except Exception as e:
        print(f"[-] Network error: {e}")
        sys.exit(1)

def main():
    parser = argparse.ArgumentParser(description="Check/Fix WABA Subscribed Apps")
    parser.add_argument("--waba-id", required=True, help="WhatsApp Business Account ID")
    parser.add_argument("--token", required=True, help="Meta System User Permanent Access Token")
    parser.add_argument("--api-version", default="v23.0", help="Meta Graph API Version (default: v23.0)")
    parser.add_argument("--subscribe", action="store_true", help="Force send POST subscribe request")

    args = parser.parse_args()

    base_url = f"https://graph.facebook.com/{args.api_version}/{args.waba_id}/subscribed_apps"

    print(f"[+] Querying subscribed apps on WABA: {args.waba_id}...")
    res = make_request(base_url, method="GET", token=args.token)
    print(f"[+] Current Subscribed Apps response:\n{json.dumps(res, indent=2)}")

    subscribed = False
    if "data" in res and len(res["data"]) > 0:
        subscribed = True
        print("[✓] Found active app subscription(s) on this WABA!")
    else:
        print("[!] No apps currently subscribed to this WABA.")

    if not subscribed or args.subscribe:
        print("[+] Subscribing app to WABA...")
        post_res = make_request(base_url, method="POST", token=args.token)
        print(f"[+] Subscribe result: {json.dumps(post_res, indent=2)}")
        if post_res.get("success"):
            print("[✓] Successfully subscribed app to WhatsApp Business Account!")
        else:
            print("[!] Subscription response did not return success: true. Check permissions.")

if __name__ == "__main__":
    main()
