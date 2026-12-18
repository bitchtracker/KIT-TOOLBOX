<script lang="ts">
  import { paths } from "../lib/icons";
  let { name, size }: { name: string; size?: number } = $props();
</script>

<svg viewBox="0 0 24 24" aria-hidden="true" style={size ? `width:${size}px;height:${size}px` : undefined}
  ><path d={paths[name] ?? paths.Files} /></svg
>
