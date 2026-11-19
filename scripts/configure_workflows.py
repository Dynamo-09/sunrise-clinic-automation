#!/usr/bin/env python3
"""
CLI Helper to inject real clinic configuration into all workflow JSON files
Usage:
    python scripts/configure_workflows.py --config config.env
"""

import os
import sys
import argparse

def parse_env_file(filepath):
    values = {}
    if not os.path.exists(filepath):
        print(f"[-] Config file '{filepath}' not found.")
        sys.exit(1)
    with open(filepath, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            values[k.strip()] = v.strip().strip('"').strip("'")
    return values

def main():
    parser = argparse.ArgumentParser(description="Configure Workflow JSON files with clinic values")
    parser.add_argument("--config", default="config.env.example", help="Path to config env file (default: config.env.example)")
    args = parser.parse_args()

    cfg = parse_env_file(args.config)
    print(f"[+] Loaded config from: {args.config}")

    replacements = {
        "<CLINIC_NAME>": cfg.get("CLINIC_NAME", "<CLINIC_NAME>"),
        "<DOCTOR_NAME>": cfg.get("DOCTOR_NAME", "<DOCTOR_NAME>"),
        "<CLINIC_PHONE>": cfg.get("CLINIC_PHONE", "<CLINIC_PHONE>"),
        "<OWNER_EMAIL>": cfg.get("OWNER_EMAIL", "<OWNER_EMAIL>"),
        "<PHONE_NUMBER_ID>": cfg.get("PHONE_NUMBER_ID", "<PHONE_NUMBER_ID>")
    }

    workflows_dir = os.path.join(os.path.dirname(__file__), "..", "workflows")
    workflow_files = [f for f in os.listdir(workflows_dir) if f.endswith(".json")]

    for wf_file in workflow_files:
        path = os.path.join(workflows_dir, wf_file)
        with open(path, "r", encoding="utf-8") as f:
            content = f.read()

        updated_content = content
        count = 0
        for placeholder, val in replacements.items():
            if placeholder in updated_content and val != placeholder:
                occurrences = updated_content.count(placeholder)
                updated_content = updated_content.replace(placeholder, val)
                count += occurrences

        with open(path, "w", encoding="utf-8") as f:
            f.write(updated_content)

        print(f"[✓] {wf_file}: replaced {count} placeholder(s)")

    print("[✓] All workflow files configured and ready for import into n8n!")

if __name__ == "__main__":
    main()
