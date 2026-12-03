"use client";

import React, { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/Button";

interface TeamMemberOption {
  id: string;
  userId: string | null;
  employeeId: string | null;
  userName: string;
  roleInProject?: string;
}

export default function NewChangeRequestPage() {
  const { id: projectId } = useParams<{ id: string }>();
  const router = useRouter();

  const [form, setForm] = useState({
    title: "",
    crNumber: "",
    description: "",
    orderValueInr: "",
    plannedHours: "",
    poNumber: "",
    status: "requested",
  });
  const [teamMembers, setTeamMembers] = useState<TeamMemberOption[]>([]);
  const [selectedAssignees, setSelectedAssignees] = useState<TeamMemberOption[]>([]);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`/api/pmt/projects/${projectId}/team`, { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (active && data.success && Array.isArray(data.team)) {
          setTeamMembers(data.team);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [projectId]);

  const isSelected = (member: TeamMemberOption) =>
    selectedAssignees.some(
      (a) =>
        (member.userId && a.userId === member.userId) ||
        (member.employeeId && a.employeeId === member.employeeId) ||
        a.userName === member.userName
    );

  const toggleAssignee = (member: TeamMemberOption) => {
    setSelectedAssignees((prev) => {
      const exists = prev.some(
        (a) =>
          (member.userId && a.userId === member.userId) ||
          (member.employeeId && a.employeeId === member.employeeId) ||
          a.userName === member.userName
      );
      if (exists) {
        return prev.filter(
          (a) =>
            !(
              (member.userId && a.userId === member.userId) ||
              (member.employeeId && a.employeeId === member.employeeId) ||
              a.userName === member.userName
            )
        );
      }
      return [...prev, member];
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) {
      setError("Please enter a title for the Change Request.");
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const fd = new FormData();
      fd.append("title", form.title.trim());
      if (form.crNumber.trim()) fd.append("crNumber", form.crNumber.trim());
      if (form.description.trim()) fd.append("description", form.description.trim());
      fd.append("orderValueInr", form.orderValueInr || "0");
      fd.append("plannedHours", form.plannedHours || "0");
      if (form.poNumber.trim()) fd.append("poNumber", form.poNumber.trim());
      fd.append("status", form.status);
      if (selectedAssignees.length > 0) {
        fd.append(
          "assignees",
          JSON.stringify(
            selectedAssignees.map((a) => ({
              userId: a.userId,
              employeeId: a.employeeId,
              userName: a.userName,
            }))
          )
        );
      }
      if (selectedFile) fd.append("file", selectedFile);

      const res = await fetch(`/api/pmt/projects/${projectId}/change-requests`, {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to create Change Request");
      }

      router.push(`/pmt/${projectId}?tab=change_requests`);
      router.refresh();
    } catch (err: any) {
      setError(err.message || "Failed to submit Change Request");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <Link
            href={`/pmt/${projectId}?tab=change_requests`}
            className="text-xs font-semibold text-navy-500 hover:text-navy-800"
          >
            ← Back to Project Change Requests
          </Link>
          <h1 className="text-2xl font-bold text-navy-900 mt-1">
            Add Change Request (CR)
          </h1>
          <p className="text-xs text-navy-500 mt-0.5">
            Log a new scope/order value change request for this project.
          </p>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700">
          {error}
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="bg-white rounded-2xl border border-navy-900/10 p-6 shadow-xs space-y-4"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-navy-700 mb-1">
              CR Title <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              required
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="e.g. Additional Analytics Module"
              className="w-full rounded-lg border border-navy-900/15 px-3 py-2 text-sm text-navy-900 focus:border-navy-700 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-navy-700 mb-1">
              CR Number (Optional)
            </label>
            <input
              type="text"
              value={form.crNumber}
              onChange={(e) => setForm({ ...form, crNumber: e.target.value })}
              placeholder="Auto-generated if blank"
              className="w-full rounded-lg border border-navy-900/15 px-3 py-2 text-sm text-navy-900 focus:border-navy-700 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-navy-700 mb-1">
              Status
            </label>
            <select
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value })}
              className="w-full rounded-lg border border-navy-900/15 px-3 py-2 text-sm text-navy-900 focus:border-navy-700 focus:outline-none"
            >
              <option value="requested">Requested (Under Evaluation)</option>
              <option value="approved">Approved</option>
              <option value="in_progress">In Progress</option>
              <option value="completed">Completed</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-navy-700 mb-1">
              Order Value (₹)
            </label>
            <input
              type="number"
              min="0"
              step="any"
              value={form.orderValueInr}
              onChange={(e) => setForm({ ...form, orderValueInr: e.target.value })}
              placeholder="0"
              className="w-full rounded-lg border border-navy-900/15 px-3 py-2 text-sm text-navy-900 focus:border-navy-700 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-navy-700 mb-1">
              Planned Hours
            </label>
            <input
              type="number"
              min="0"
              step="any"
              value={form.plannedHours}
              onChange={(e) => setForm({ ...form, plannedHours: e.target.value })}
              placeholder="0"
              className="w-full rounded-lg border border-navy-900/15 px-3 py-2 text-sm text-navy-900 focus:border-navy-700 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-navy-700 mb-1">
              PO Number (Optional)
            </label>
            <input
              type="text"
              value={form.poNumber}
              onChange={(e) => setForm({ ...form, poNumber: e.target.value })}
              placeholder="e.g. PO-2026-091"
              className="w-full rounded-lg border border-navy-900/15 px-3 py-2 text-sm text-navy-900 focus:border-navy-700 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-navy-700 mb-1">
              Upload PO or CR Document
            </label>
            <input
              type="file"
              onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
              className="w-full text-xs text-navy-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-navy-50 file:text-navy-700 hover:file:bg-navy-100"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-navy-700 mb-1">
              Description / Scope
            </label>
            <textarea
              rows={4}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Describe the change request scope and deliverables..."
              className="w-full rounded-lg border border-navy-900/15 px-3 py-2 text-sm text-navy-900 focus:border-navy-700 focus:outline-none"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-navy-700 mb-1.5">
              Assign Employees (Optional — for timesheet logging)
            </label>
            {teamMembers.length === 0 ? (
              <p className="text-xs text-navy-500">
                No project team members found. You can also assign employees after creating the CR.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-48 overflow-y-auto rounded-lg border border-navy-900/15 p-3 bg-neutral-50/50">
                {teamMembers.map((member) => {
                  const checked = isSelected(member);
                  return (
                    <label
                      key={member.id}
                      className={`flex items-center gap-2 rounded-md border px-2.5 py-2 text-xs cursor-pointer transition-colors ${
                        checked
                          ? "border-navy-700 bg-navy-50 text-navy-900 font-medium"
                          : "border-navy-900/10 bg-white text-navy-700 hover:bg-neutral-50"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleAssignee(member)}
                        className="rounded border-navy-300 text-navy-900 focus:ring-navy-700"
                      />
                      <span className="truncate">{member.userName}</span>
                      {member.roleInProject && (
                        <span className="ml-auto text-[10px] text-navy-500 shrink-0">
                          {member.roleInProject}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-3 border-t border-neutral-100">
          <Link
            href={`/pmt/${projectId}?tab=change_requests`}
            className="px-4 py-2 text-xs font-semibold rounded-lg border border-navy-200 text-navy-700 hover:bg-neutral-50 transition-colors"
          >
            Cancel
          </Link>
          <Button type="submit" variant="primary" loading={submitting} disabled={submitting}>
            Add Change Request
          </Button>
        </div>
      </form>
    </div>
  );
}
