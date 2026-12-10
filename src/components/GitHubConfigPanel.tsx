import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Eye, EyeOff, KeyRound, Save, Trash2 } from 'lucide-react';
import type { GitHubConfig } from '../types';
import { isGitHubConfigured } from '../services/githubApi';

interface GitHubConfigPanelProps {
  config: GitHubConfig;
  expanded: boolean;
  onToggleExpand: () => void;
  onSave: (next: GitHubConfig) => void;
  onClearToken: () => void;
}

export function GitHubConfigPanel({
  config,
  expanded,
  onToggleExpand,
  onSave,
  onClearToken,
}: GitHubConfigPanelProps) {
  const [owner, setOwner] = useState(config.owner);
  const [repo, setRepo] = useState(config.repo);
  const [branch, setBranch] = useState(config.branch || 'main');
  const [token, setToken] = useState(config.token);
  const [showToken, setShowToken] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [savedHint, setSavedHint] = useState(false);

  useEffect(() => {
    setOwner(config.owner);
    setRepo(config.repo);
    setBranch(config.branch || 'main');
    setToken(config.token);
  }, [config]);

  const configured = isGitHubConfigured(config);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned: GitHubConfig = {
      owner: owner.trim(),
      repo: repo.trim(),
      branch: branch.trim() || 'main',
      token: token.trim(),
    };
    onSave(cleaned);
    setConfirmClear(false);
    setSavedHint(true);
    window.setTimeout(() => setSavedHint(false), 2400);
  };

  return (
    <section
      id="github-config"
      className="rounded-xl border border-[#1e2e26] bg-[#0d1511]"
      aria-labelledby="github-config-heading"
    >
      <button
        type="button"
        onClick={onToggleExpand}
        className="flex min-h-[56px] w-full cursor-pointer items-center justify-between gap-4 px-5 py-4 text-left transition-colors duration-150 hover:bg-[#111c16]"
        aria-expanded={expanded}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-4 w-4 shrink-0 text-[#3fd8ee]" aria-hidden="true" />
            <h2
              id="github-config-heading"
              className="truncate text-[16px] font-semibold text-[#e8f1ec]"
            >
              Kết nối GitHub API
            </h2>
          </div>
          <p className="mt-1 truncate text-[13px] text-[#9cb0a5]">
            {configured ? (
              <>
                <span className="font-mono text-[#e8f1ec]">
                  {config.owner}/{config.repo}
                </span>
                <span className="mx-1.5 text-[#5b7166]" aria-hidden="true">
                  ·
                </span>
                <span>Nhánh {config.branch || 'main'}</span>
                <span className="mx-1.5 text-[#5b7166]" aria-hidden="true">
                  ·
                </span>
                <span className="text-[#27d884]">Đã lưu cục bộ</span>
              </>
            ) : (
              'Nhập Owner, Repo và Token có quyền workflow (chỉ lưu trên trình duyệt này)'
            )}
          </p>
        </div>
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#1e2e26] bg-[#142019] text-[#9cb0a5]">
          {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </span>
      </button>

      {expanded ? (
        <form
          onSubmit={handleSubmit}
          className="border-t border-[#1e2e26] px-5 pb-5 pt-4 space-y-4"
        >
          <p className="text-[13px] leading-relaxed text-[#9cb0a5]">
            Thông tin này chỉ được lưu trong{' '}
            <code className="font-mono text-[12px] text-[#e8f1ec]">localStorage</code> của
            trình duyệt và gửi trực tiếp tới{' '}
            <code className="font-mono text-[12px] text-[#e8f1ec]">api.github.com</code>,
            không lưu trong mã nguồn công khai.
          </p>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label
                htmlFor="gh-owner"
                className="mb-1.5 block text-[13px] font-medium text-[#b9cbc1]"
              >
                GitHub Owner
              </label>
              <input
                id="gh-owner"
                type="text"
                autoComplete="username"
                placeholder="vd: ten-tai-khoan"
                value={owner}
                onChange={(e) => setOwner(e.target.value)}
                className="min-h-[44px] w-full rounded-lg border border-[#24372d] bg-[#142019] px-3.5 py-2.5 font-mono text-[14px] text-[#e8f1ec] placeholder-[#5b7166] transition-colors focus:border-[#27d884]"
              />
            </div>

            <div>
              <label
                htmlFor="gh-repo"
                className="mb-1.5 block text-[13px] font-medium text-[#b9cbc1]"
              >
                Repository Name
              </label>
              <input
                id="gh-repo"
                type="text"
                autoComplete="off"
                placeholder="vd: minecraft-afk-bot"
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
                className="min-h-[44px] w-full rounded-lg border border-[#24372d] bg-[#142019] px-3.5 py-2.5 font-mono text-[14px] text-[#e8f1ec] placeholder-[#5b7166] transition-colors focus:border-[#27d884]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label
                htmlFor="gh-token"
                className="mb-1.5 block text-[13px] font-medium text-[#b9cbc1]"
              >
                GitHub Personal Access Token
              </label>
              <div className="relative flex items-center">
                <input
                  id="gh-token"
                  type={showToken ? 'text' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="ghp_... hoặc github_pat_..."
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  className="min-h-[44px] w-full rounded-lg border border-[#24372d] bg-[#142019] py-2.5 pl-3.5 pr-12 font-mono text-[14px] text-[#e8f1ec] placeholder-[#5b7166] transition-colors focus:border-[#27d884]"
                />
                <button
                  type="button"
                  onClick={() => setShowToken((prev) => !prev)}
                  aria-label={showToken ? 'Ẩn token' : 'Hiện token'}
                  className="absolute right-1 flex h-10 w-10 cursor-pointer items-center justify-center rounded-md text-[#9cb0a5] transition-colors hover:text-[#e8f1ec]"
                >
                  {showToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <p className="mt-1.5 text-[12px] text-[#7c9487]">
                Classic Token cần tick quyền <span className="font-mono text-[#b9cbc1]">workflow</span>. Fine-grained Token cần quyền{' '}
                <span className="font-mono text-[#b9cbc1]">Actions: Read and write</span>.
              </p>
            </div>

            <div>
              <label
                htmlFor="gh-branch"
                className="mb-1.5 block text-[13px] font-medium text-[#b9cbc1]"
              >
                Nhánh chạy
              </label>
              <input
                id="gh-branch"
                type="text"
                autoComplete="off"
                placeholder="main"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                className="min-h-[44px] w-full rounded-lg border border-[#24372d] bg-[#142019] px-3.5 py-2.5 font-mono text-[14px] text-[#e8f1ec] placeholder-[#5b7166] transition-colors focus:border-[#27d884]"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="submit"
                className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-[#27d884] px-4 py-2 text-[14px] font-semibold text-[#05140d] transition-colors duration-150 hover:bg-[#34e390] active:translate-y-[1px]"
              >
                <Save className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Lưu cấu hình</span>
              </button>

              {savedHint ? (
                <span className="text-[13px] font-medium text-[#27d884]">Đã lưu vào trình duyệt</span>
              ) : null}
            </div>

            {config.token ? (
              confirmClear ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onClearToken();
                      setToken('');
                      setConfirmClear(false);
                    }}
                    className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#f0706b] bg-[#2a1414] px-3.5 py-2 text-[13px] font-semibold text-[#f0706b] transition-colors hover:bg-[#381a1a]"
                  >
                    Xác nhận xoá token
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="inline-flex min-h-[44px] cursor-pointer items-center whitespace-nowrap rounded-lg border border-[#24372d] bg-[#142019] px-3 py-2 text-[13px] font-medium text-[#9cb0a5] hover:text-[#e8f1ec]"
                  >
                    Huỷ
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#24372d] bg-[#142019] px-3.5 py-2 text-[13px] font-medium text-[#9cb0a5] transition-colors hover:border-[#f0706b]/60 hover:text-[#f0706b]"
                >
                  <Trash2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Xoá token</span>
                </button>
              )
            ) : null}
          </div>
        </form>
      ) : null}
    </section>
  );
}
