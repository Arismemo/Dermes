# Governance

This document explains who decides what in the Dermes repository, how a pull request is reviewed and merged, and how contributions are credited. The day-to-day workflow is in [CONTRIBUTING.md](CONTRIBUTING.md). Behavior in the community is covered by the [Code of Conduct](CODE_OF_CONDUCT.md), and security reports by [SECURITY.md](SECURITY.md).

## Roles

| Role | Responsibilities | Permissions |
| --- | --- | --- |
| Contributor | Reports problems, proposes changes, reviews and opens pull requests. | Reads the repository, files issues, comments, reviews pull requests, pushes branches to a fork. |
| Maintainer | Triages issues, reviews and merges pull requests, keeps labels and the project board in order, and acts as a Community Moderator under the Code of Conduct. | Everything a contributor can do, plus pushing branches, merging, closing issues and pull requests, and managing labels and projects. |
| Owner | Decides open questions, changes this document and the release process, and cuts releases or names who does. | Administrator access: branch protection, Actions secrets, repository settings, and blocking an account from the repository. |

Dermes is small, and one person can hold more than one role. The people behind the roles are listed on the repository's access pages and not in this document, so the document stays correct when access changes.

- An owner invites new maintainers. There is no number of pull requests that earns the role; it follows a record of useful changes, careful reviews and patience with other people's work.
- A maintainer who wants to step down says so in an issue or pull request, and an owner removes their access.

Dermes is a client for [Hermes Agent](https://github.com/NousResearch/hermes-agent) and an independent project. Problems in the agent or its API server belong in the upstream tracker. Dermes works with what the Hermes API provides and is tested against the version named in the README.

## How decisions are made

- A bug fix or a small improvement needs no prior agreement. Open a pull request that follows [CONTRIBUTING.md](CONTRIBUTING.md).
- A feature is discussed on an issue first. A maintainer confirms the direction before a large change is written, so that work is not spent on something that will not be merged. [ROADMAP.md](ROADMAP.md) records the outcome of these discussions.
- Disagreements are settled in the issue or pull request, with reasons that others can read. If maintainers cannot agree, an owner decides.
- A decision can be revisited when new information arrives. Reopen the issue and say what changed.
- Changes to this document, the Code of Conduct, [SECURITY.md](SECURITY.md), the license, the workflows in `.github/workflows/`, or branch protection need the approval of an owner.

## Review

Anyone may review a pull request, and reviews from people who are not maintainers are welcome. Only an approval from a maintainer who is not the author counts toward the merge gate.

A reviewer checks that:

- the change does what the linked issue asks for and nothing more;
- it follows the conventions in [CONTRIBUTING.md](CONTRIBUTING.md) and, for the interface, [DESIGN.md](DESIGN.md);
- the verification in the description is real: the listed commands were run and the results are shown;
- it carries no key, token, or private conversation data;
- the author can explain every part of it. Generated or copied code that the author cannot explain is not merged, whatever produced it.

| Change | Approval needed |
| --- | --- |
| Documentation, tests, interface text, application code | One maintainer other than the author |
| Credential storage, the content security policy, web view permissions, the release workflow, signing | One owner other than the author |
| The files listed under "How decisions are made" | One owner other than the author |

- A "Request changes" review blocks the merge until that reviewer approves, or another maintainer states in the pull request why the concern no longer applies.
- An approval does not survive a new push. Push the fixes and ask for a fresh review.
- A maintainer's own pull request needs an approving review from another maintainer. When the author is the only maintainer, the rest of the merge gate still applies and the author merges it; the pull request then shows that nobody else reviewed it.

## Merge gate

GitHub enforces the first three rules on `main`. The rest is the project's rule.

1. The branch is up to date with `main`.
2. CI passes on the latest commit.
3. Every review conversation is resolved.
4. The review rule above is satisfied.
5. The checklist in the pull request is truthful: the change was verified as described, a bug fix has a test that fails without it, a user-visible change has a changelog entry, and documents that the change made stale are updated in the same pull request.
6. A maintainer merges with a merge commit. History on `main` is never rewritten.

An issue or pull request can be closed without merging, with the reason stated: it repeats existing work, it asks for something the roadmap lists as not planned, or the questions about it stayed unanswered. Closing is not final when the reason changes.

## Releases

Only a person named by an owner pushes a release tag. Pushing a `v*` tag starts the release workflow, and the steps are in [CONTRIBUTING.md](CONTRIBUTING.md#releases).

## Attribution and license

- Git history is the record of authorship. Pull requests are merged with a merge commit, so every commit keeps its author.
- A `Co-authored-by:` trailer in a commit message names a second person who wrote part of it.
- An approval is recorded by the GitHub review. No `Signed-off-by:` line is required.
- A contribution is licensed under the [MIT License](LICENSE), the license of the repository. There is no contributor agreement to sign.
- The changelog credits the reporter of a security problem unless they prefer to stay unnamed.
- When release notes credit contributors, they follow what each contributor asked for: the name to use, or no name. Say it on the pull request. Without a statement, the credit uses the name on the commits, which Git history shows in any case. No email address or other contact detail is published unless the contributor asks for it.

## Private reports

- Vulnerability reports arrive through GitHub's private vulnerability reporting, as [SECURITY.md](SECURITY.md) describes. The people who can read them are the maintainers with access to that page. A report and the name of its reporter are not shared publicly without the reporter's consent.
- Conduct reports go through the reporting tools of GitHub, as the [Code of Conduct](CODE_OF_CONDUCT.md#reporting-an-issue) describes. A report sent to the repository is read by the maintainers, who act with the moderation tools GitHub provides; a report is not quoted, and its reporter is not named. Because there is no private channel, they do not ask for evidence, they do not warn anyone in public or name the person reported, and where a reminder helps they post a neutral one in the same discussion. A report sent to GitHub Support alone is not guaranteed to reach the project. The security channel above is not used for conduct reports.
- If someone posts a key, a token, or private data by mistake, tell them at once so that they can replace the secret and remove or edit the post.
