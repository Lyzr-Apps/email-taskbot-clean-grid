'use client'

import { useState, useCallback, useRef, useEffect } from 'react'
import { callAIAgent, type AIAgentResponse } from '@/lib/aiAgent'
import { useAgentActivityStream, ActivityPanel, generateSessionId } from '@/lib/activityStream'
import parseLLMJson from '@/lib/jsonParser'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Slider } from '@/components/ui/slider'
import {
  HiOutlineMail,
  HiOutlineClipboardCheck,
  HiOutlineBell,
  HiOutlineRefresh,
  HiOutlineClock,
  HiOutlineChevronDown,
  HiOutlineChevronUp,
  HiOutlinePencil,
  HiOutlineCheck,
  HiOutlineX,
  HiOutlineExclamation,
  HiOutlineInbox,
  HiOutlineUser,
  HiOutlineFilter,
} from 'react-icons/hi'
import { FiSend, FiSlack, FiLoader, FiCheckCircle, FiAlertCircle, FiArrowRight } from 'react-icons/fi'

// ─── Agent IDs ───────────────────────────────────────────────────────────────
const MANAGER_AGENT_ID = '698bbb77b1df35821e273b78'
const SLACK_NOTIFIER_AGENT_ID = '698bbb68036b365400497da6'

// ─── Types ───────────────────────────────────────────────────────────────────
interface ExtractedTask {
  id: string
  taskDescription: string
  priority: 'high' | 'medium' | 'low'
  assignee: string
  sourceEmail: string
  sourceSubject: string
  selected: boolean
  isEditing: boolean
  notificationStatus: 'pending' | 'sending' | 'sent' | 'failed'
}

interface EmailPreview {
  id: string
  sender: string
  subject: string
  body: string
  timestamp: string
  expanded: boolean
}

interface NotificationLog {
  id: string
  taskDescription: string
  assignee: string
  timestamp: string
  status: 'sent' | 'failed'
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function parseManagerResponse(result: AIAgentResponse): { emails: EmailPreview[]; tasks: ExtractedTask[] } {
  const emails: EmailPreview[] = []
  const tasks: ExtractedTask[] = []

  if (!result.success) return { emails, tasks }

  const rawText = result.raw_response || result.response?.message || result.response?.result?.text || ''
  const parsed = typeof rawText === 'string' ? parseLLMJson(rawText) : rawText

  // Try extracting tasks from various response shapes
  let taskArray: any[] = []

  if (Array.isArray(parsed)) {
    taskArray = parsed
  } else if (parsed && typeof parsed === 'object') {
    // Look for task arrays in common keys
    const possibleKeys = ['tasks', 'extracted_tasks', 'actionable_items', 'result', 'data']
    for (const key of possibleKeys) {
      if (Array.isArray(parsed[key])) {
        taskArray = parsed[key]
        break
      }
    }
    // Also look for emails
    const emailKeys = ['emails', 'email_list', 'fetched_emails']
    for (const key of emailKeys) {
      if (Array.isArray(parsed[key])) {
        parsed[key].forEach((e: any, i: number) => {
          emails.push({
            id: `email-${i}`,
            sender: e.sender || e.from || e.senderEmail || 'Unknown',
            subject: e.subject || e.subject_line || 'No Subject',
            body: e.body || e.snippet || e.preview || '',
            timestamp: e.timestamp || e.date || e.received_at || '',
            expanded: false,
          })
        })
        break
      }
    }
  }

  // If we got a raw text response with JSON code blocks, parse the tasks from it
  if (taskArray.length === 0 && typeof rawText === 'string') {
    const jsonMatch = rawText.match(/```json\s*\n([\s\S]*?)\n```/)
    if (jsonMatch) {
      try {
        const innerParsed = JSON.parse(jsonMatch[1])
        if (Array.isArray(innerParsed)) {
          taskArray = innerParsed
        } else if (innerParsed && typeof innerParsed === 'object') {
          for (const key of ['tasks', 'extracted_tasks', 'result']) {
            if (Array.isArray(innerParsed[key])) {
              taskArray = innerParsed[key]
              break
            }
          }
        }
      } catch {}
    }
  }

  // Also try parsing the normalized result
  if (taskArray.length === 0 && result.response?.result) {
    const res = result.response.result
    if (Array.isArray(res)) {
      taskArray = res
    } else if (typeof res === 'object') {
      for (const key of ['tasks', 'extracted_tasks', 'actionable_items', 'text']) {
        const val = (res as Record<string, any>)[key]
        if (Array.isArray(val)) {
          taskArray = val
          break
        }
        if (typeof val === 'string') {
          const innerParsed = parseLLMJson(val)
          if (Array.isArray(innerParsed)) {
            taskArray = innerParsed
            break
          }
        }
      }
    }
  }

  // Map tasks to our interface
  taskArray.forEach((t: any, i: number) => {
    if (t && typeof t === 'object') {
      tasks.push({
        id: `task-${i}`,
        taskDescription: t.taskDescription || t.task_description || t.description || t.task || 'Unknown task',
        priority: normalizePriority(t.priority),
        assignee: t.assignee || t.assigned_to || t.owner || 'Unassigned',
        sourceEmail: t.sourceEmail || t.source_email || t.from || '',
        sourceSubject: t.sourceSubject || t.source_subject || t.email_subject || '',
        selected: true,
        isEditing: false,
        notificationStatus: 'pending',
      })
    }
  })

  return { emails, tasks }
}

function normalizePriority(p: any): 'high' | 'medium' | 'low' {
  if (typeof p !== 'string') return 'medium'
  const lower = p.toLowerCase()
  if (lower.includes('high') || lower.includes('urgent') || lower.includes('critical')) return 'high'
  if (lower.includes('low') || lower.includes('minor')) return 'low'
  return 'medium'
}

function getPriorityColor(p: string): string {
  switch (p) {
    case 'high': return 'bg-red-500/20 text-red-400 border-red-500/30'
    case 'medium': return 'bg-yellow-500/20 text-yellow-400 border-yellow-500/30'
    case 'low': return 'bg-green-500/20 text-green-400 border-green-500/30'
    default: return 'bg-blue-500/20 text-blue-400 border-blue-500/30'
  }
}

// ─── Main Component ──────────────────────────────────────────────────────────

export default function Home() {
  // State
  const [emailCount, setEmailCount] = useState(10)
  const [analyzing, setAnalyzing] = useState(false)
  const [emails, setEmails] = useState<EmailPreview[]>([])
  const [tasks, setTasks] = useState<ExtractedTask[]>([])
  const [notifying, setNotifying] = useState(false)
  const [notificationLogs, setNotificationLogs] = useState<NotificationLog[]>([])
  const [lastSyncTime, setLastSyncTime] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [showNotificationLog, setShowNotificationLog] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)

  // Activity stream for manager agent
  const activityStream = useAgentActivityStream()

  // Session ref for consistent session across calls
  const sessionRef = useRef<string>('')

  // ─── Analysis ────────────────────────────────────────────────────────────
  const handleAnalyzeEmails = useCallback(async () => {
    setAnalyzing(true)
    setErrorMessage(null)
    setStatusMessage('Initiating email analysis...')
    setTasks([])
    setEmails([])

    // Generate session for activity stream
    const sessionId = generateSessionId(MANAGER_AGENT_ID)
    sessionRef.current = sessionId
    activityStream.connect(sessionId)

    try {
      const message = `Analyze my last ${emailCount} emails from Gmail and extract all actionable tasks. For each task, provide: taskDescription, priority (high/medium/low), assignee, sourceEmail, sourceSubject. Return the tasks as a JSON array.`

      const result = await callAIAgent(message, MANAGER_AGENT_ID, {
        session_id: sessionId,
      })

      const { emails: parsedEmails, tasks: parsedTasks } = parseManagerResponse(result)

      if (parsedTasks.length > 0) {
        setTasks(parsedTasks)
        setEmails(parsedEmails)
        setLastSyncTime(new Date().toLocaleString())
        setStatusMessage(`Found ${parsedTasks.length} actionable tasks from ${parsedEmails.length || emailCount} emails`)
      } else if (result.success) {
        // Agent responded but couldn't extract tasks (possibly raw text)
        const rawMsg = result.response?.message || result.response?.result?.text || ''
        if (typeof rawMsg === 'string' && rawMsg.length > 0) {
          setStatusMessage(rawMsg.substring(0, 200))
        } else {
          setStatusMessage('Analysis complete. No actionable tasks found in your recent emails.')
        }
      } else {
        setErrorMessage(result.error || 'Failed to analyze emails. Please check your Gmail connection.')
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'An unexpected error occurred')
    } finally {
      setAnalyzing(false)
    }
  }, [emailCount, activityStream])

  // ─── Notifications ───────────────────────────────────────────────────────
  const handleSendNotifications = useCallback(async () => {
    const selectedTasks = tasks.filter(t => t.selected)
    if (selectedTasks.length === 0) return

    setNotifying(true)
    setErrorMessage(null)
    setStatusMessage('Sending notifications to Slack...')

    // Mark selected tasks as sending
    setTasks(prev => prev.map(t => t.selected ? { ...t, notificationStatus: 'sending' as const } : t))

    try {
      const taskList = selectedTasks.map((t, i) =>
        `Task ${i + 1} - Assignee: ${t.assignee}, Description: ${t.taskDescription}, Priority: ${t.priority}, Source: ${t.sourceEmail} - ${t.sourceSubject}`
      ).join('. ')

      const message = `Send the following task notifications to the Slack test channel: ${taskList}`

      const result = await callAIAgent(message, SLACK_NOTIFIER_AGENT_ID)

      const newLogs: NotificationLog[] = []
      const now = new Date().toLocaleString()

      if (result.success) {
        setTasks(prev => prev.map(t => {
          if (t.selected) {
            newLogs.push({
              id: `log-${Date.now()}-${t.id}`,
              taskDescription: t.taskDescription,
              assignee: t.assignee,
              timestamp: now,
              status: 'sent',
            })
            return { ...t, notificationStatus: 'sent' as const, selected: false }
          }
          return t
        }))
        setStatusMessage(`${selectedTasks.length} notification${selectedTasks.length > 1 ? 's' : ''} sent to Slack`)
      } else {
        setTasks(prev => prev.map(t => {
          if (t.selected) {
            newLogs.push({
              id: `log-${Date.now()}-${t.id}`,
              taskDescription: t.taskDescription,
              assignee: t.assignee,
              timestamp: now,
              status: 'failed',
            })
            return { ...t, notificationStatus: 'failed' as const }
          }
          return t
        }))
        setErrorMessage(result.error || 'Failed to send Slack notifications. Check your Slack connection.')
      }

      setNotificationLogs(prev => [...newLogs, ...prev])
      setShowNotificationLog(true)
    } catch (err) {
      setTasks(prev => prev.map(t => t.selected ? { ...t, notificationStatus: 'failed' as const } : t))
      setErrorMessage(err instanceof Error ? err.message : 'Failed to send notifications')
    } finally {
      setNotifying(false)
    }
  }, [tasks])

  // ─── Task Editing ────────────────────────────────────────────────────────
  const toggleTaskSelection = (taskId: string) => {
    setTasks(prev => prev.map(t => t.id === taskId ? { ...t, selected: !t.selected } : t))
  }

  const selectAllTasks = () => {
    const allSelected = tasks.every(t => t.selected)
    setTasks(prev => prev.map(t => ({ ...t, selected: !allSelected })))
  }

  const startEditing = (taskId: string) => {
    setTasks(prev => prev.map(t => t.id === taskId ? { ...t, isEditing: true } : t))
  }

  const saveEdit = (taskId: string, field: 'taskDescription' | 'assignee', value: string) => {
    setTasks(prev => prev.map(t =>
      t.id === taskId ? { ...t, [field]: value, isEditing: false } : t
    ))
  }

  const cancelEdit = (taskId: string) => {
    setTasks(prev => prev.map(t => t.id === taskId ? { ...t, isEditing: false } : t))
  }

  const toggleEmailExpand = (emailId: string) => {
    setEmails(prev => prev.map(e => e.id === emailId ? { ...e, expanded: !e.expanded } : e))
  }

  const selectedCount = tasks.filter(t => t.selected).length

  // ─── Render ──────────────────────────────────────────────────────────────
  return (
    <div className="min-h-screen p-6 font-sans" style={{ letterSpacing: '-0.01em', lineHeight: '1.55' }}>
      {/* Header */}
      <header className="max-w-[1440px] mx-auto mb-8">
        <div className="glass-panel rounded-2xl px-8 py-5 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[hsl(210,100%,65%)]/20">
              <HiOutlineMail className="w-5 h-5 text-[hsl(210,100%,65%)]" />
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-[hsl(210,40%,95%)]">
                Email Task Orchestrator
              </h1>
              <p className="text-sm text-[hsl(210,30%,60%)]">
                Analyze emails, extract tasks, notify your team
              </p>
            </div>
          </div>
          <div className="flex items-center gap-4">
            {lastSyncTime && (
              <div className="flex items-center gap-2 text-sm text-[hsl(210,30%,60%)]">
                <HiOutlineClock className="w-4 h-4" />
                <span>Last sync: {lastSyncTime}</span>
              </div>
            )}
            <div className="flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full ${analyzing ? 'bg-yellow-400 animate-pulse' : tasks.length > 0 ? 'bg-[hsl(142,65%,45%)]' : 'bg-[hsl(210,30%,60%)]'}`} />
              <span className="text-sm text-[hsl(210,30%,60%)]">
                {analyzing ? 'Analyzing...' : tasks.length > 0 ? 'Ready' : 'Idle'}
              </span>
            </div>
          </div>
        </div>
      </header>

      {/* Status Messages */}
      {(errorMessage || statusMessage) && (
        <div className="max-w-[1440px] mx-auto mb-6">
          {errorMessage && (
            <div className="glass-panel rounded-xl px-5 py-3 border-l-4 border-l-[hsl(0,65%,45%)] flex items-center gap-3">
              <FiAlertCircle className="w-5 h-5 text-[hsl(0,65%,45%)] shrink-0" />
              <p className="text-sm text-red-300">{errorMessage}</p>
              <button onClick={() => setErrorMessage(null)} className="ml-auto text-[hsl(210,30%,60%)] hover:text-white transition-colors">
                <HiOutlineX className="w-4 h-4" />
              </button>
            </div>
          )}
          {statusMessage && !errorMessage && (
            <div className="glass-panel rounded-xl px-5 py-3 border-l-4 border-l-[hsl(210,100%,65%)] flex items-center gap-3">
              <FiCheckCircle className="w-5 h-5 text-[hsl(210,100%,65%)] shrink-0" />
              <p className="text-sm text-[hsl(210,40%,95%)]">{statusMessage}</p>
              <button onClick={() => setStatusMessage(null)} className="ml-auto text-[hsl(210,30%,60%)] hover:text-white transition-colors">
                <HiOutlineX className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Main Content - Two Column Layout */}
      <div className="max-w-[1440px] mx-auto grid grid-cols-1 lg:grid-cols-[2fr_3fr] gap-6">
        {/* Left Column - Email Analysis Controls & Source Emails */}
        <div className="space-y-6">
          {/* Analysis Controls */}
          <Card className="glass-panel-strong border-[hsl(225,35%,22%)] rounded-2xl overflow-hidden">
            <CardHeader className="pb-4">
              <CardTitle className="text-base font-semibold text-[hsl(210,40%,95%)] flex items-center gap-2">
                <HiOutlineFilter className="w-5 h-5 text-[hsl(210,100%,65%)]" />
                Analysis Controls
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-5">
              {/* Email Count Slider */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <label className="text-sm font-medium text-[hsl(210,30%,60%)]">Emails to analyze</label>
                  <span className="text-sm font-semibold text-[hsl(210,100%,65%)] tabular-nums">{emailCount}</span>
                </div>
                <Slider
                  value={[emailCount]}
                  onValueChange={(v) => setEmailCount(v[0])}
                  min={10}
                  max={20}
                  step={1}
                  className="w-full"
                />
                <div className="flex justify-between mt-1">
                  <span className="text-xs text-[hsl(210,30%,60%)]">10</span>
                  <span className="text-xs text-[hsl(210,30%,60%)]">20</span>
                </div>
              </div>

              {/* Analyze Button */}
              <Button
                onClick={handleAnalyzeEmails}
                disabled={analyzing}
                className="w-full h-12 text-base font-semibold rounded-xl bg-[hsl(210,100%,65%)] text-[hsl(225,45%,8%)] hover:bg-[hsl(210,100%,72%)] disabled:opacity-50 transition-all shadow-lg shadow-[hsl(210,100%,65%)]/20"
              >
                {analyzing ? (
                  <span className="flex items-center gap-2">
                    <FiLoader className="w-5 h-5 animate-spin" />
                    Analyzing Emails...
                  </span>
                ) : (
                  <span className="flex items-center gap-2">
                    <HiOutlineMail className="w-5 h-5" />
                    Analyze Emails
                  </span>
                )}
              </Button>
            </CardContent>
          </Card>

          {/* Activity Stream (Manager Agent) */}
          {(activityStream.status !== 'idle' || activityStream.events.length > 0) && (
            <Card className="glass-panel-strong border-[hsl(225,35%,22%)] rounded-2xl overflow-hidden">
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-semibold text-[hsl(210,40%,95%)] flex items-center gap-2">
                    {activityStream.status === 'running' && <FiLoader className="w-4 h-4 animate-spin text-[hsl(210,100%,65%)]" />}
                    {activityStream.status === 'completed' && <FiCheckCircle className="w-4 h-4 text-[hsl(142,65%,45%)]" />}
                    {activityStream.status === 'error' && <FiAlertCircle className="w-4 h-4 text-[hsl(0,65%,45%)]" />}
                    Agent Activity
                  </CardTitle>
                  {activityStream.isConnected && (
                    <span className="flex items-center gap-1.5 text-xs text-[hsl(142,65%,45%)]">
                      <span className="w-1.5 h-1.5 rounded-full bg-[hsl(142,65%,45%)] animate-pulse" />
                      Live
                    </span>
                  )}
                </div>
                {activityStream.activeAgent && (
                  <p className="text-xs text-[hsl(210,30%,60%)] mt-1">
                    Running: <span className="font-medium text-[hsl(210,40%,95%)]">{activityStream.activeAgent}</span>
                  </p>
                )}
              </CardHeader>
              <CardContent className="pt-0">
                <div className="max-h-48 overflow-y-auto space-y-1.5 py-2">
                  {Array.isArray(activityStream.events) && activityStream.events.map((event, index) => (
                    <div key={index} className="flex items-start gap-2 text-xs">
                      <span className="mt-0.5 shrink-0">
                        {event.event_type === 'thinking' && <span className="w-2 h-2 rounded-full bg-yellow-400 inline-block" />}
                        {event.event_type === 'processing' && event.status === 'in_progress' && <FiLoader className="w-3 h-3 animate-spin text-[hsl(210,100%,65%)]" />}
                        {event.event_type === 'processing' && event.status === 'completed' && <FiCheckCircle className="w-3 h-3 text-[hsl(142,65%,45%)]" />}
                        {event.event_type === 'processing' && event.status === 'failed' && <FiAlertCircle className="w-3 h-3 text-[hsl(0,65%,45%)]" />}
                        {event.event_type === 'llm_generation' && <span className="w-2 h-2 rounded-full bg-purple-400 inline-block" />}
                        {event.event_type === 'completion' && <FiCheckCircle className="w-3 h-3 text-[hsl(142,65%,45%)]" />}
                        {event.event_type === 'error' && <FiAlertCircle className="w-3 h-3 text-[hsl(0,65%,45%)]" />}
                      </span>
                      <span className={`${event.event_type === 'error' ? 'text-red-400' : 'text-[hsl(210,30%,60%)]'}`}>
                        {event.agent_name && <span className="font-medium text-[hsl(210,40%,95%)]">{event.agent_name}: </span>}
                        {event.message}
                      </span>
                    </div>
                  ))}
                  {activityStream.status === 'running' && activityStream.events.length === 0 && (
                    <div className="flex items-center gap-2 text-xs text-[hsl(210,30%,60%)]">
                      <FiLoader className="w-3 h-3 animate-spin" />
                      Waiting for agent activity...
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Source Emails */}
          <Card className="glass-panel-strong border-[hsl(225,35%,22%)] rounded-2xl overflow-hidden">
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-semibold text-[hsl(210,40%,95%)] flex items-center gap-2">
                <HiOutlineInbox className="w-5 h-5 text-[hsl(210,100%,65%)]" />
                Source Emails
                {emails.length > 0 && (
                  <Badge variant="secondary" className="ml-auto bg-[hsl(225,40%,18%)] text-[hsl(210,30%,60%)] border-[hsl(225,35%,22%)]">
                    {emails.length}
                  </Badge>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent>
              {emails.length === 0 ? (
                <div className="text-center py-8">
                  <HiOutlineInbox className="w-10 h-10 text-[hsl(210,30%,60%)]/40 mx-auto mb-3" />
                  <p className="text-sm text-[hsl(210,30%,60%)]">
                    {analyzing ? 'Fetching emails...' : 'Click "Analyze Emails" to fetch your inbox'}
                  </p>
                  {analyzing && (
                    <div className="mt-4 space-y-3">
                      {[1, 2, 3].map(i => (
                        <div key={i} className="skeleton-shimmer h-14 rounded-xl" />
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2 max-h-[400px] overflow-y-auto pr-1">
                  {emails.map(email => (
                    <div
                      key={email.id}
                      className="rounded-xl border border-[hsl(225,35%,22%)] bg-[hsl(225,50%,10%)]/50 overflow-hidden transition-all"
                    >
                      <button
                        onClick={() => toggleEmailExpand(email.id)}
                        className="w-full px-4 py-3 flex items-center gap-3 text-left hover:bg-[hsl(225,35%,20%)]/30 transition-colors"
                      >
                        <div className="w-8 h-8 rounded-lg bg-[hsl(225,40%,18%)] flex items-center justify-center shrink-0">
                          <HiOutlineUser className="w-4 h-4 text-[hsl(210,30%,60%)]" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-[hsl(210,40%,95%)] truncate">{email.subject}</p>
                          <p className="text-xs text-[hsl(210,30%,60%)] truncate">{email.sender}</p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {email.timestamp && (
                            <span className="text-xs text-[hsl(210,30%,60%)]">{email.timestamp}</span>
                          )}
                          {email.expanded ? (
                            <HiOutlineChevronUp className="w-4 h-4 text-[hsl(210,30%,60%)]" />
                          ) : (
                            <HiOutlineChevronDown className="w-4 h-4 text-[hsl(210,30%,60%)]" />
                          )}
                        </div>
                      </button>
                      {email.expanded && email.body && (
                        <div className="px-4 pb-3 border-t border-[hsl(225,35%,22%)]">
                          <p className="text-xs text-[hsl(210,30%,60%)] mt-2 whitespace-pre-wrap leading-relaxed">
                            {email.body}
                          </p>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right Column - Task Review & Notifications */}
        <div className="space-y-6">
          {/* Task Review Table */}
          <Card className="glass-panel-strong border-[hsl(225,35%,22%)] rounded-2xl overflow-hidden">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base font-semibold text-[hsl(210,40%,95%)] flex items-center gap-2">
                  <HiOutlineClipboardCheck className="w-5 h-5 text-[hsl(142,65%,45%)]" />
                  Extracted Tasks
                  {tasks.length > 0 && (
                    <Badge variant="secondary" className="bg-[hsl(225,40%,18%)] text-[hsl(210,30%,60%)] border-[hsl(225,35%,22%)]">
                      {tasks.length}
                    </Badge>
                  )}
                </CardTitle>
                {tasks.length > 0 && (
                  <div className="flex items-center gap-3">
                    <button
                      onClick={selectAllTasks}
                      className="text-xs font-medium text-[hsl(210,100%,65%)] hover:text-[hsl(210,100%,72%)] transition-colors"
                    >
                      {tasks.every(t => t.selected) ? 'Deselect All' : 'Select All'}
                    </button>
                  </div>
                )}
              </div>
            </CardHeader>
            <CardContent>
              {tasks.length === 0 ? (
                <div className="text-center py-12">
                  <HiOutlineClipboardCheck className="w-12 h-12 text-[hsl(210,30%,60%)]/30 mx-auto mb-3" />
                  <p className="text-sm text-[hsl(210,30%,60%)] mb-1">
                    {analyzing ? 'Extracting tasks from emails...' : 'No tasks extracted yet'}
                  </p>
                  <p className="text-xs text-[hsl(210,30%,60%)]/60">
                    {analyzing ? 'The AI is analyzing your emails for actionable items' : 'Analyze your emails to get started'}
                  </p>
                  {analyzing && (
                    <div className="mt-6 space-y-3">
                      {[1, 2, 3, 4].map(i => (
                        <div key={i} className="skeleton-shimmer h-16 rounded-xl" />
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2 max-h-[500px] overflow-y-auto pr-1">
                  {tasks.map(task => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      onToggle={toggleTaskSelection}
                      onStartEdit={startEditing}
                      onSaveEdit={saveEdit}
                      onCancelEdit={cancelEdit}
                    />
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Action Bar */}
          {tasks.length > 0 && (
            <Card className="glass-panel-strong border-[hsl(225,35%,22%)] rounded-2xl overflow-hidden">
              <CardContent className="py-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-4">
                    <div className="flex items-center gap-2">
                      <FiSlack className="w-5 h-5 text-[hsl(210,100%,65%)]" />
                      <span className="text-sm text-[hsl(210,40%,95%)]">
                        <span className="font-semibold text-[hsl(210,100%,65%)]">{selectedCount}</span> task{selectedCount !== 1 ? 's' : ''} selected
                      </span>
                    </div>
                    <FiArrowRight className="w-4 h-4 text-[hsl(210,30%,60%)]" />
                    <span className="text-sm text-[hsl(210,30%,60%)]">Slack test channel</span>
                  </div>
                  <Button
                    onClick={handleSendNotifications}
                    disabled={selectedCount === 0 || notifying}
                    className="h-10 px-6 font-semibold rounded-xl bg-[hsl(142,65%,45%)] text-white hover:bg-[hsl(142,65%,52%)] disabled:opacity-50 transition-all shadow-lg shadow-[hsl(142,65%,45%)]/20"
                  >
                    {notifying ? (
                      <span className="flex items-center gap-2">
                        <FiLoader className="w-4 h-4 animate-spin" />
                        Sending...
                      </span>
                    ) : (
                      <span className="flex items-center gap-2">
                        <FiSend className="w-4 h-4" />
                        Send Notifications
                      </span>
                    )}
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Notification Log */}
          {notificationLogs.length > 0 && (
            <Card className="glass-panel-strong border-[hsl(225,35%,22%)] rounded-2xl overflow-hidden">
              <CardHeader className="pb-2">
                <button
                  onClick={() => setShowNotificationLog(!showNotificationLog)}
                  className="w-full flex items-center justify-between"
                >
                  <CardTitle className="text-base font-semibold text-[hsl(210,40%,95%)] flex items-center gap-2">
                    <HiOutlineBell className="w-5 h-5 text-[hsl(45,90%,50%)]" />
                    Notification Log
                    <Badge variant="secondary" className="bg-[hsl(225,40%,18%)] text-[hsl(210,30%,60%)] border-[hsl(225,35%,22%)]">
                      {notificationLogs.length}
                    </Badge>
                  </CardTitle>
                  {showNotificationLog ? (
                    <HiOutlineChevronUp className="w-5 h-5 text-[hsl(210,30%,60%)]" />
                  ) : (
                    <HiOutlineChevronDown className="w-5 h-5 text-[hsl(210,30%,60%)]" />
                  )}
                </button>
              </CardHeader>
              {showNotificationLog && (
                <CardContent className="pt-0">
                  <div className="space-y-2 max-h-[300px] overflow-y-auto">
                    {notificationLogs.map(log => (
                      <div
                        key={log.id}
                        className="flex items-center gap-3 px-4 py-3 rounded-xl border border-[hsl(225,35%,22%)] bg-[hsl(225,50%,10%)]/50"
                      >
                        {log.status === 'sent' ? (
                          <FiCheckCircle className="w-4 h-4 text-[hsl(142,65%,45%)] shrink-0" />
                        ) : (
                          <FiAlertCircle className="w-4 h-4 text-[hsl(0,65%,45%)] shrink-0" />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="text-sm text-[hsl(210,40%,95%)] truncate">{log.taskDescription}</p>
                          <p className="text-xs text-[hsl(210,30%,60%)]">
                            Assigned to {log.assignee}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className={`text-xs px-2 py-0.5 rounded-full ${
                            log.status === 'sent'
                              ? 'bg-[hsl(142,65%,45%)]/20 text-[hsl(142,65%,45%)]'
                              : 'bg-[hsl(0,65%,45%)]/20 text-[hsl(0,65%,45%)]'
                          }`}>
                            {log.status === 'sent' ? 'Sent' : 'Failed'}
                          </span>
                          <span className="text-xs text-[hsl(210,30%,60%)]">{log.timestamp}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              )}
            </Card>
          )}

          {/* Quick Stats */}
          {tasks.length > 0 && (
            <div className="grid grid-cols-3 gap-4">
              <Card className="glass-panel border-[hsl(225,35%,22%)] rounded-2xl">
                <CardContent className="py-4 text-center">
                  <p className="text-2xl font-bold text-[hsl(210,100%,65%)]">{tasks.length}</p>
                  <p className="text-xs text-[hsl(210,30%,60%)] mt-1">Total Tasks</p>
                </CardContent>
              </Card>
              <Card className="glass-panel border-[hsl(225,35%,22%)] rounded-2xl">
                <CardContent className="py-4 text-center">
                  <p className="text-2xl font-bold text-[hsl(0,65%,55%)]">{tasks.filter(t => t.priority === 'high').length}</p>
                  <p className="text-xs text-[hsl(210,30%,60%)] mt-1">High Priority</p>
                </CardContent>
              </Card>
              <Card className="glass-panel border-[hsl(225,35%,22%)] rounded-2xl">
                <CardContent className="py-4 text-center">
                  <p className="text-2xl font-bold text-[hsl(142,65%,45%)]">{notificationLogs.filter(l => l.status === 'sent').length}</p>
                  <p className="text-xs text-[hsl(210,30%,60%)] mt-1">Notifications Sent</p>
                </CardContent>
              </Card>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── Task Row Component ──────────────────────────────────────────────────────

function TaskRow({
  task,
  onToggle,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
}: {
  task: ExtractedTask
  onToggle: (id: string) => void
  onStartEdit: (id: string) => void
  onSaveEdit: (id: string, field: 'taskDescription' | 'assignee', value: string) => void
  onCancelEdit: (id: string) => void
}) {
  const [editDescription, setEditDescription] = useState(task.taskDescription)
  const [editAssignee, setEditAssignee] = useState(task.assignee)
  const descRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (task.isEditing && descRef.current) {
      descRef.current.focus()
    }
  }, [task.isEditing])

  const handleSave = () => {
    onSaveEdit(task.id, 'taskDescription', editDescription)
    onSaveEdit(task.id, 'assignee', editAssignee)
  }

  return (
    <div className={`group rounded-xl border transition-all ${
      task.selected
        ? 'border-[hsl(210,100%,65%)]/30 bg-[hsl(210,100%,65%)]/5'
        : 'border-[hsl(225,35%,22%)] bg-[hsl(225,50%,10%)]/50'
    } ${task.notificationStatus === 'sent' ? 'opacity-60' : ''}`}>
      <div className="px-4 py-3 flex items-start gap-3">
        {/* Checkbox */}
        <div className="pt-0.5">
          <Checkbox
            checked={task.selected}
            onCheckedChange={() => onToggle(task.id)}
            className="border-[hsl(225,35%,30%)] data-[state=checked]:bg-[hsl(210,100%,65%)] data-[state=checked]:border-[hsl(210,100%,65%)]"
          />
        </div>

        {/* Task Content */}
        <div className="min-w-0 flex-1">
          {task.isEditing ? (
            <div className="space-y-2">
              <Input
                ref={descRef}
                value={editDescription}
                onChange={e => setEditDescription(e.target.value)}
                className="h-8 text-sm bg-[hsl(225,35%,25%)] border-[hsl(225,35%,30%)] text-[hsl(210,40%,95%)] rounded-lg"
                placeholder="Task description"
              />
              <div className="flex items-center gap-2">
                <Input
                  value={editAssignee}
                  onChange={e => setEditAssignee(e.target.value)}
                  className="h-8 text-sm bg-[hsl(225,35%,25%)] border-[hsl(225,35%,30%)] text-[hsl(210,40%,95%)] rounded-lg w-40"
                  placeholder="Assignee"
                />
                <button
                  onClick={handleSave}
                  className="p-1.5 rounded-lg bg-[hsl(142,65%,45%)]/20 text-[hsl(142,65%,45%)] hover:bg-[hsl(142,65%,45%)]/30 transition-colors"
                >
                  <HiOutlineCheck className="w-4 h-4" />
                </button>
                <button
                  onClick={() => {
                    setEditDescription(task.taskDescription)
                    setEditAssignee(task.assignee)
                    onCancelEdit(task.id)
                  }}
                  className="p-1.5 rounded-lg bg-[hsl(0,65%,45%)]/20 text-[hsl(0,65%,45%)] hover:bg-[hsl(0,65%,45%)]/30 transition-colors"
                >
                  <HiOutlineX className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <p className="text-sm font-medium text-[hsl(210,40%,95%)] leading-snug">
                  {task.taskDescription}
                </p>
                <button
                  onClick={() => {
                    setEditDescription(task.taskDescription)
                    setEditAssignee(task.assignee)
                    onStartEdit(task.id)
                  }}
                  className="opacity-0 group-hover:opacity-100 p-1 rounded-md hover:bg-[hsl(225,35%,20%)] transition-all"
                >
                  <HiOutlinePencil className="w-3.5 h-3.5 text-[hsl(210,30%,60%)]" />
                </button>
              </div>
              <div className="flex items-center gap-3 mt-1.5">
                <div className="flex items-center gap-1.5">
                  <HiOutlineUser className="w-3.5 h-3.5 text-[hsl(210,30%,60%)]" />
                  <span className="text-xs text-[hsl(210,30%,60%)]">{task.assignee}</span>
                </div>
                {task.sourceEmail && (
                  <>
                    <span className="text-[hsl(225,35%,22%)]">|</span>
                    <span className="text-xs text-[hsl(210,30%,60%)] truncate max-w-[200px]">
                      {task.sourceSubject || task.sourceEmail}
                    </span>
                  </>
                )}
              </div>
            </>
          )}
        </div>

        {/* Right Side - Priority & Status */}
        <div className="flex items-center gap-2 shrink-0">
          <span className={`text-xs px-2.5 py-1 rounded-full border font-medium ${getPriorityColor(task.priority)}`}>
            {task.priority}
          </span>
          {task.notificationStatus === 'sent' && (
            <FiCheckCircle className="w-4 h-4 text-[hsl(142,65%,45%)]" />
          )}
          {task.notificationStatus === 'sending' && (
            <FiLoader className="w-4 h-4 animate-spin text-[hsl(210,100%,65%)]" />
          )}
          {task.notificationStatus === 'failed' && (
            <FiAlertCircle className="w-4 h-4 text-[hsl(0,65%,45%)]" />
          )}
        </div>
      </div>
    </div>
  )
}
