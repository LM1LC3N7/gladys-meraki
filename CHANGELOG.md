# Changelog

All notable changes to this integration are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release workflow moves that section
under the version it ships, and the section becomes the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.2] - 2026-12-08

### Changed

- Docs: trademark notice for Cisco Meraki (no logo: the Cisco trademark rules could not be read)

## [0.1.1] - 2026-12-03

### Added

- First version: a Meraki organization read through the official Dashboard API v1 with an API key
  (5 regions), read only (`GET` on four routes only): access points and switches online, clients online
  per network, presence of up to 32 chosen MAC addresses with an away delay, never "away" from an
  incomplete list; one request at a time, 250 ms apart at least; 429/5xx pause kept in `/data`; a refused
  key kept as two 8-bit salted marks and never tried again alone; docs in English and French.

[Unreleased]: https://github.com/LM1LC3N7/gladys-meraki/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/LM1LC3N7/gladys-meraki/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-meraki/releases/tag/v0.1.1
