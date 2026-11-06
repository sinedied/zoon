# Test engines

Engines that exist to test the host, not to play: they keep test plug ids (62900–62999), are never released or
added to the app's catalog (which reads only [engines/](../../engines/README.md)), and are built and checked with
the same `opz` commands as any engine (`npm run opz -- check|sim|crashcheck|cycles dev/test-engines/<name>`; `opz
check` with no argument includes them). Their slots stay recorded in
[dev/sdk/memory-slots.md](../sdk/memory-slots.md). `host_probe` is the hardware A/B's test instrument
([dev/docs/open-questions.md](../docs/open-questions.md), "Hardware A/B checklist").
