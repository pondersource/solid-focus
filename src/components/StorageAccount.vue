<template>
    <Account v-if="$solid.hasLoggedIn()" />
    <Button
        v-else
        size="icon"
        variant="ghost"
        :aria-label="$td('user.menu', 'Configuration')"
        :title="$td('user.menu', 'Configuration')"
        @click="$ui.modal(SettingsModal)"
    >
        <i-zondicons-cog class="size-5" />
    </Button>
</template>

<script setup lang="ts">
import { Button, SettingsModal } from '@aerogel/core';
import { Account } from '@aerogel/plugin-local-first';
</script>
