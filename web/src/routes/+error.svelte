<script lang="ts">
    import { onMount } from "svelte";
    import { page } from "$app/state";
    import { goto } from "$app/navigation";
    import { defaultNavPage } from "$lib/subnav";

    onMount(() => {
        if (page.error?.message === "Not Found") {
            if (page.url.pathname.startsWith("/settings")) {
                goto(defaultNavPage("settings"), { replace: true });
            } else if (page.url.pathname.startsWith("/about")) {
                goto(defaultNavPage("about"), { replace: true });
            } else {
                goto("/", { replace: true });
            }
        }
    });
</script>
