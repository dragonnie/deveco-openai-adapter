# Contributing to DevEco OpenAI Adapter

Thank you for considering contributing! This document explains how to get involved.

## Ways to Contribute

- **Bug Reports** — File a GitHub issue with clear reproduction steps.
- **Feature Requests** — Suggest improvements with a use-case description.
- **Pull Requests** — Submit code changes for review.
- **Documentation** — Improve README, API docs, or examples.

## Setup

1. Fork the repository and clone it locally:

   ```bash
   git clone https://github.com/your-username/deveco-openai-adapter.git
   cd deveco-openai-adapter
   ```

2. Node.js ≥ 18 is required. No build step is needed — the project is a single-file Node.js app with zero dependencies.

3. Copy `.env.example` to `.env` and fill in your DevEco service credentials:

   ```bash
   cp .env.example .env
   ```

4. Start the adapter:

   ```bash
   node server.js
   ```

## Commit Guidelines

- Use [Conventional Commits](https://www.conventionalcommits.org/):
  - `feat:` new feature
  - `fix:` bug fix
  - `docs:` documentation-only change
  - `chore:` maintenance / tooling
  - `refactor:` code restructure without behavior change
- Keep commits atomic and focused.
- Include a clear commit message describing **what** and **why**.

## Pull Request Checklist

- [ ] No secrets, passwords, or API keys committed (use `.env` which is git-ignored)
- [ ] No hardcoded user-specific paths, ports, or credentials
- [ ] Changes are tested locally against a running DevEco instance
- [ ] README or documentation updated if behavior changed
- [ ] No `.log` / `.out` / runtime artifacts accidentally included

## Code Style

- CommonJS (`require`) modules
- Single-quote strings, 2-space indent, semicolons
- No external dependencies — keep the project dependency-free
