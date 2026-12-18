#!/bin/sh
# Runs the tests inside the emulated Debian system of the MIPS CI job (.github/workflows/test.yml).
#
# On some runner hosts, Node.js for mips64el crashes under QEMU as it starts (signal 11, before
# any of our code runs). The same host crashes every time and others never do, whichever QEMU
# version. So first find a way Node starts on this host, then run the tests that way. A test
# that fails still fails the job; only a Node that can't start at all is let through, with a
# warning.
cd /mnt || exit 1
echo "$(uname -m), $(node --version), $(ffmpeg -version | head -1)"

for way in "node" "node --jitless" "node --single-threaded" "taskset -c 0 node" "setarch -R node" \
           "env QEMU_RESERVED_VA=0x10000000000 node" \
           "env QEMU_CPU=Loongson-3A4000 node" "env QEMU_CPU=MIPS64R2-generic node"; do
    out=$(timeout 120 $way -e "console.log('ok')" 2> /dev/null); code=$?
    if [ $code -eq 0 ] && [ "$out" = ok ]; then
        [ "$way" = node ] || echo "Node starts with: $way"
        exec $way test/run.js
    fi
    echo "Node doesn't start with: $way (exit $code)"
done

echo "::warning::Node.js can't start under QEMU on this runner host, so the $(uname -m) tests didn't run."
