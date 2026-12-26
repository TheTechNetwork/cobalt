#!/bin/bash
# tests the services that changed since $BASE_SHA. tests all of them
# if shared api code changed, or if there is no base to compare with.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
all=$(node api/src/util/test get-services | jq -r '.[]')
selected=""

if [ -n "${BASE_SHA:-}" ]; then
    while read -r file; do
        case "$file" in
            # docs and unit tests don't change what a service returns
            api/*.md|*.test.js) ;;
            api/src/processing/services/*|api/src/util/tests/*)
                name=$(basename "$file")
                name=${name%%.*}
                # helpers in these folders don't belong to one service
                if ! grep -qxF "$name" <<< "$all"; then
                    selected=$all
                    break
                fi
                selected+="$name"$'\n'
                ;;
            api/*|packages/*|pnpm-lock.yaml|.github/*test-services*)
                selected=$all
                break
                ;;
        esac
    done < <(git diff --name-only "$BASE_SHA...HEAD")
else
    selected=$all
fi

failed=()
for service in $(sort -u <<< "$selected"); do
    echo "== $service"
    node api/src/util/test run-tests-for "$service" || failed+=("$service")
done

if [ ${#failed[@]} -gt 0 ]; then
    echo "::error::failed services: ${failed[*]}"
    exit 1
fi
