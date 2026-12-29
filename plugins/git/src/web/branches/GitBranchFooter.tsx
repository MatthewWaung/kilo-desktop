import { useQuery } from "@tanstack/react-query";
import { GitBranchIcon } from "lucide-react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import type { ComposerContext } from "@kilo-desktop/plugin-chat/contracts";

import { Repository } from "../../contracts";
import { branchesQuery, repositoryTypeQuery } from "../shared/repository-queries";

function BranchLabel({ directory }: { directory: string }) {
	const repository = useDomainObject(Repository);
	const type = useQuery(repositoryTypeQuery(repository, directory));
	const regular = type.data?.kind === "regular";
	const branches = useQuery({
		...branchesQuery(repository, directory),
		enabled: repository !== null && regular,
	});
	if (type.isError || !regular || branches.isError || !branches.data) return null;
	const branch = branches.data.currentBranch ?? "Detached HEAD";
	return (
		<span
			data-qa-id="git-branch-label"
			aria-label={`Branch ${branch}`}
			title={branch}
			className="text-foreground/70 flex h-7 min-w-0 items-center gap-1.5 text-xs"
		>
			<GitBranchIcon className="text-foreground/40 size-3 shrink-0" aria-hidden />
			<span className="truncate">{branch}</span>
		</span>
	);
}

/**
 * The branch of the folder a chat works in (its worktree when it has one).
 * Hidden until a repository and its branch information are available.
 */
export function GitBranchFooter({ directory }: ComposerContext) {
	if (!directory) return null;
	return <BranchLabel directory={directory} />;
}
