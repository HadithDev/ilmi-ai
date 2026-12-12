# Trivy ignore policy: findings that cannot apply to a container, by RULE rather
# than by CVE id. Passed to every `trivy` call with --ignore-policy.
#
# Keep this to whole classes that are impossible in a container. A finding that
# is merely inconvenient goes in .trivyignore by id, where review sees it.
package trivy

import rego.v1

default ignore := false

# linux-libc-dev is the kernel's userspace HEADERS, pulled in by build-essential.
# Debian files every kernel CVE against it, but a container runs the HOST's
# kernel, so none of them can be exploited through the image. The first backend
# PR scan (2026-12-12) was blocked by two of these (CVE-2026-139281,
# CVE-2026-99362), and new ones land every few weeks; listing them by id would
# block deploys forever for nothing. Host kernel patching is the ECS AMI's job.
ignore if input.PkgName == "linux-libc-dev"
