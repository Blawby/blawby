import type { ComputedRef, InjectionKey } from 'vue'
import type { DashboardScopeHeaderModel } from './DashboardScopeHeader.vue'
import type { WorkspaceDescription } from '~/utils/workspace-description'
import type { DashboardWorkspaceLink } from '~/composables/useDashboardOrganization'

export const dashboardScopeHeaderModelKey: InjectionKey<ComputedRef<DashboardScopeHeaderModel>> = Symbol('dashboard-scope-header-model')
export const dashboardWorkspaceLinksKey: InjectionKey<ComputedRef<readonly DashboardWorkspaceLink[]>> = Symbol('dashboard-workspace-links')

export const dashboardPersonalWorkspaceKey: InjectionKey<ComputedRef<WorkspaceDescription | undefined>> = Symbol('dashboard-personal-workspace')
