<script setup lang="ts">
import { ref } from 'vue'
import playIcon from './assets/icons/icon_play.png'
import successIcon from './assets/icons/icon_success.png'
import bugIcon from './assets/icons/icon_bug.png'
import speedIcon from './assets/icons/icon_speed.png'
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
  { id: 'success', icon: successIcon, label: 'Successes' },
  { id: 'bug', icon: bugIcon, label: 'Bugs found' },
  { id: 'speed', icon: speedIcon, label: 'Performance' },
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

    <div class="dashboard-card" v-if="activeMenu !== 'play' && activeMenu !== 'architecture' && activeMenu !== 'settings' && activeMenu !== 'results'">
      <h2 style="font-size: 1.2rem; font-weight: 500; margin-bottom: 16px; color: var(--text-main);">
        <span v-if="activeMenu === 'play'">Ready to execute Test Suite</span>
        <span v-else-if="activeMenu === 'success'">Passed Tests Overview</span>
        <span v-else-if="activeMenu === 'bug'">Known Issues Tracking</span>
        <span v-else-if="activeMenu === 'speed'">Performance Metrics</span>
        <span v-else-if="activeMenu === 'results'">Analytics & Reports</span>
        <span v-else-if="activeMenu === 'settings'">Configuration</span>
      </h2>
      <p style="color: var(--text-muted); line-height: 1.6;">
        <!-- Placeholder content based on active menu -->
        <span v-if="activeMenu === 'play'">
          Select a test suite from the standard library to begin the automation process.
        </span>
        <span v-else>
          Select a section from the sidebar to view details and analytics. This area will populate with data panels.
        </span>
      </p>
    </div>

    <!-- Graphical Editor -->
    <SystemArchitecture v-if="activeMenu === 'architecture'" />

    <ScenarioView v-if="activeMenu === 'play'" />

    <SettingsView v-if="activeMenu === 'settings'" />

    <AnalyticsView v-if="activeMenu === 'results'" />
  </div>
</template>
