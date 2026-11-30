import {
  BookOpen,
  CalendarDays,
  ChartNoAxesCombined,
  Focus,
  Sparkles,
  LayoutDashboard,
  Clock3,
  ListTodo,
  NotebookPen,
  Settings,
  type LucideIcon,
} from 'lucide-react'

export type NavigationItem = {
  label: string
  to: string
  icon: LucideIcon
}

export const primaryNavigation: NavigationItem[] = [
{ label: 'Study', to: '/library', icon: BookOpen },
{ label: 'Study assistant', to: '/assistant', icon: Sparkles},
  
  
  
]

export const workspaceNavigation: NavigationItem[] = [
  { label: 'Day planner', to: '/day-planner', icon: NotebookPen },
{ label: 'Schedule', to: '/schedule', icon: CalendarDays },
  { label: 'Tasks', to: '/tasks', icon: ListTodo },
  
]

export const settingsNavigation: NavigationItem[] = [
{ label: 'Focus', to: '/focus', icon: Clock3 },
  { label: 'Progress', to: '/progress', icon: ChartNoAxesCombined },
]

export const pageDetails: Record<string, { title: string}> = {
  '/dashboard': { title: 'Home', },
  '/schedule': { title: 'Schedule', },
  '/day-planner': { title: 'Day planner', },
  '/tasks': { title: 'Tasks', },
  '/library': { title: 'Study', },
  '/library/import': { title: 'Import material', },
  '/assistant': { title: 'Study assistant', },
  '/focus': { title: 'Focus', },
  '/progress': { title: 'Progress', },
  '/settings': { title: 'Settings', },
}
