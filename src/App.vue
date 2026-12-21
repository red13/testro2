<script setup lang="ts">
import { ref } from 'vue'
import playIcon from './assets/icons/icon_play.png'
import resultsIcon from './assets/icons/icon_results.png'
import settingsIcon from './assets/icons/icon_settings.png'
import archIcon from './assets/icons/icon_architecture.png'
import appLogo from './assets/app_logo.png'
import SystemArchitecture from './components/SystemArchitecture.vue'
import SettingsView from './components/SettingsView.vue'
import ScenarioView from './components/ScenarioView.vue'
import AnalyticsView from './components/AnalyticsView.vue'

const activeMenu = ref('play')

const menuItems = [
  { id: 'play', icon: playIcon, label: 'Scenarios' },
  { id: 'architecture', icon: archIcon, label: 'System Architecture' },
  { id: 'results', icon: resultsIcon, label: 'Results' },
  { id: 'settings', icon: settingsIcon, label: 'Settings' }
]
</script>

<template>
  <div class="sidebar">
    <div 
      v-for="item in menuItems" 
      :key="item.id"
      class="sidebar-btn"
      :class="{ active: activeMenu === item.id }"
      @click="activeMenu = item.id"
      :title="item.label"
    >
      <img :src="item.icon" :alt="item.label" />
    </div>
  </div>

  <div class="main-content">
    <div class="header" style="display: flex; align-items: center; gap: 20px;">
      <div style="background: rgba(139, 92, 246, 0.1); border-radius: 16px; padding: 8px; box-shadow: 0 0 20px rgba(139, 92, 246, 0.2); border: 1px solid rgba(139, 92, 246, 0.3);">
        <img :src="appLogo" alt="Logo" style="width: 56px; height: 56px; display: block;" />
      </div>
      <div>
        <h1 style="margin-bottom: 0; line-height: 1.1;">testro2 Dashboard</h1>
        <p style="color: var(--text-muted); margin-top: 8px;">A premium automated testing interface.</p>
      </div>
    </div>

    <!-- Graphical Editor -->
    <SystemArchitecture v-if="activeMenu === 'architecture'" />

    <ScenarioView v-if="activeMenu === 'play'" />

    <SettingsView v-if="activeMenu === 'settings'" />

    <AnalyticsView v-if="activeMenu === 'results'" />
  </div>
</template>
