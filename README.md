# SBOM Signal: exploited vulnerability check

A GitHub Action that checks the components of your software against the lists of **actively exploited vulnerabilities**: the CISA Known Exploited Vulnerabilities catalog (KEV) and the exploited list of the EU Vulnerability Database (ENISA EUVD).

Under the EU Cyber Resilience Act (Article 14), an actively exploited vulnerability in a product with digital elements starts a reporting duty: an early warning within 24 hours of becoming aware of it, a notification within 72 hours and a final report later. A general vulnerability scanner shows hundreds of findings; this check shows only the few that start that clock.

## Usage

```yaml
name: Exploited vulnerability check
on:
  push:
    branches: [main]
  pull_request:
  release:
    types: [published]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: cra-alerts-service/sbom-signal-action@v1
        with:
          fail-on-exploited: true
```

Without an `sbom` input, the action generates a CycloneDX SBOM of the repository with [Syft](https://github.com/anchore/sbom-action). To check an SBOM you already build:

```yaml
      - uses: cra-alerts-service/sbom-signal-action@v1
        with:
          sbom: build/sbom.cdx.json
```

The result appears in the job summary: each actively exploited CVE, the components and versions it affects, and the versions that fix it.

## Badge

Show the result on your README. The job summary of each run gives the badge for your repository, ready to paste; it is GitHub's own status image of the workflow:

```markdown
[![Actively exploited vulnerabilities: checked](https://github.com/OWNER/REPO/actions/workflows/exploited.yml/badge.svg?branch=main)](https://sbomsignal.com/badge/?repo=OWNER/REPO)
```

The link explains to your visitors what the check covers: [sbomsignal.com/badge](https://sbomsignal.com/badge/).

## Example

See it at work in the [example repository](https://github.com/cra-alerts-service/sbom-signal-action-example/actions): the first run fails on Log4Shell, the run after the log4j update passes.

## Inputs

| Input | Default | Description |
|---|---|---|
| `sbom` | | Path to a CycloneDX or SPDX JSON SBOM. Empty: generate one with Syft. |
| `path` | `.` | Directory to scan when the SBOM is generated. |
| `fail-on-exploited` | `false` | Fail the job when an actively exploited vulnerability is found. |
| `fail-on-cpe-match` | `false` | Also fail the job on a possible match by CPE (see below). |
| `upload-key` | | Optional SBOM Signal upload key (use a secret). Sends the SBOM for continuous monitoring of the release. |
| `version` | tag name | Release version sent with the upload. |
| `support-until` | | End of support for the release (YYYY-MM-DD), sent with the upload. |

## Outputs

| Output | Description |
|---|---|
| `exploited-count` | Number of actively exploited vulnerabilities found. |
| `exploited-cves` | Their CVE ids, comma-separated. |
| `cpe-match-count` | Number of possible matches by CPE (not counted in `exploited-count`). |
| `cpe-match-cves` | Their CVE ids, comma-separated. |
| `sbom-file` | Path of the SBOM that was checked. |

## What is checked

Components with an exact version from npm, PyPI, Maven (and Gradle), Go, Cargo, NuGet, RubyGems and Composer, and Debian, Red Hat, SUSE, Rocky Linux and AlmaLinux packages (deb and rpm package URLs with the distribution release, as Syft writes them for a container image; Ubuntu, Alpine and Wolfi packages are not covered yet). Vulnerabilities are looked up in [OSV.dev](https://osv.dev) and matched against the KEV and EUVD lists, which [SBOM Signal](https://sbomsignal.com) refreshes every 4 hours. Firmware and C/C++ SBOMs whose components carry a CPE identifier (Yocto, Buildroot, Zephyr, Syft on binaries) are matched by CPE against the NVD data of the exploited CVEs and listed separately as possible matches: a build often carries the fix as a backported patch, so check each one. Components with neither a CPE nor a supported package URL (Conan, vcpkg) are not covered.

## Data

Without `upload-key`, the SBOM never leaves the runner. Only package names and versions (as package URLs, or with the distribution release for Linux packages) are sent to OSV.dev, and the exploited list is downloaded from SBOM Signal. When the SBOM has components with only a CPE identifier, the CPE data of the exploited CVEs (`https://sbomsignal.com/exploited/cpe.json`, made from the NVD) is downloaded as well; the matching runs on the runner, and the CPEs are not sent anywhere. This product uses the NVD API but is not endorsed or certified by the NVD. With `upload-key`, the SBOM is also sent to SBOM Signal, as described in its [privacy notice](https://sbomsignal.com/privacy/).

## Checking every release you still support

A clean build today says nothing about next month: a vulnerability can be added to the exploited lists long after a release ships. [SBOM Signal](https://sbomsignal.com) keeps the SBOM of each supported release, checks them every 4 hours, sends an alert with the 24 and 72 hour deadlines when one matches, and drafts the reports. You can also try the [free check in your browser](https://sbomsignal.com/tools/sbom-exploited-check/).

## License

MIT
