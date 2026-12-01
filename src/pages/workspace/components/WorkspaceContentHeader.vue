<template>
    <div v-if="$tasksLists.current" class="flex items-center px-4 py-6">
        <Button
            size="icon"
            variant="ghost"
            class="p-1.5"
            :title="$workspaces.sidebar ? $t('workspaces.hideSidebar') : $t('workspaces.openSidebar')"
            :aria-label="$workspaces.sidebar ? $t('workspaces.hideSidebar') : $t('workspaces.openSidebar')"
            @click="$workspaces.toggleSidebar()"
        >
            <i-tabler-layout-sidebar-filled class="size-6" />
        </Button>
        <h1 class="ml-1 truncate text-xl font-semibold">
            {{ $listName($tasksList) }}
        </h1>
        <div class="grow" />
        <ErrorLogs />
        <Button
            size="icon"
            variant="ghost"
            :aria-label="$t('workspace.search')"
            :title="$t('workspace.search')"
            :class="!atomicMode && $solid.hasLoggedIn() && 'mr-2'"
            @click="$ui.modal(WorkspaceSearchModal)"
        >
            <i-zondicons-search class="size-5" />
        </Button>
        <StorageAccount v-if="!atomicMode" />
    </div>
</template>

<script setup lang="ts">
import { UI } from '@aerogel/core';
import { atomicMode } from '@/atomic/mode';
import StorageAccount from '@/components/StorageAccount.vue';

import { watchKeyboardShortcut } from '@/utils/composables';

import WorkspaceSearchModal from './modals/WorkspaceSearchModal.vue';

watchKeyboardShortcut('s', { prevent: true }, () => UI.modal(WorkspaceSearchModal));
</script>
