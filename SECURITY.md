# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Use GitHub's private reporting: open the **Security** tab of this repository and choose **Report a vulnerability**. Include what you found, how to reproduce it, and which version you tested. You will get an acknowledgement, and fixes are released as soon as they are ready.

## What is covered

TOIL Tracker is an internal tool you host yourself. Reports about the application code, the container and compose files, and the documented configuration are in scope. Problems in your own network, reverse proxy, Microsoft 365 tenant or mail server are not.

## Automated checks

Every push and pull request runs dependency audits (npm audit, OSV-Scanner), secret scanning (Gitleaks), static analysis (Semgrep, CodeQL) and container scanning (Hadolint, Trivy). A weekly run also scans the running app with OWASP ZAP. Dependabot keeps packages, the Docker base image and the CI actions current.
